import { Extension, Editor } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, EditorView } from '@tiptap/pm/view';
import {
  collectTopLevelBlocks,
  computeFoldableHeadingRanges,
  computeHiddenBlockPositions,
  findAncestorFoldedHeadingsForPos,
} from '../../services/headingFoldService';

export const headingFoldPluginKey = new PluginKey<HeadingFoldPluginState>('headingFold');

export interface HeadingFoldPluginState {
  readonly foldedPositions: ReadonlySet<number>;
  readonly decorations: DecorationSet;
}

type HeadingFoldMeta =
  | { readonly type: 'toggle'; readonly pos: number }
  | { readonly type: 'expandForPos'; readonly targetPos: number }
  | { readonly type: 'reset' };

function createFoldSvg(isFolded: boolean): SVGSVGElement {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('width', '10');
  svg.setAttribute('height', '10');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const horizontal = document.createElementNS(svgNS, 'line');
  horizontal.setAttribute('x1', '2.5');
  horizontal.setAttribute('y1', '6');
  horizontal.setAttribute('x2', '9.5');
  horizontal.setAttribute('y2', '6');
  svg.appendChild(horizontal);

  if (isFolded) {
    const vertical = document.createElementNS(svgNS, 'line');
    vertical.setAttribute('x1', '6');
    vertical.setAttribute('y1', '2.5');
    vertical.setAttribute('x2', '6');
    vertical.setAttribute('y2', '9.5');
    svg.appendChild(vertical);
  }

  return svg;
}

function createFoldButton(
  view: EditorView,
  getPos: () => number | undefined,
  fallbackPos: number,
  isFolded: boolean
): HTMLElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.contentEditable = 'false';
  btn.setAttribute('data-heading-fold-btn', 'true');
  btn.setAttribute('aria-expanded', isFolded ? 'false' : 'true');
  const label = isFolded ? 'Expandir conteúdo desta seção' : 'Minimizar conteúdo desta seção';
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.className = isFolded
    ? 'heading-fold-btn heading-fold-btn-collapsed'
    : 'heading-fold-btn';

  btn.appendChild(createFoldSvg(isFolded));

  btn.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });

  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();

    const rawWidgetPos = typeof getPos === 'function' ? getPos() : undefined;
    const headingPos = typeof rawWidgetPos === 'number' ? rawWidgetPos - 1 : fallbackPos;
    const meta: HeadingFoldMeta = { type: 'toggle', pos: headingPos };
    const tr = view.state.tr
      .setMeta(headingFoldPluginKey, meta)
      .setMeta('addToHistory', false);
    view.dispatch(tr);
  });

  return btn;
}

function buildFoldDecorations(
  doc: any,
  foldedPositions: ReadonlySet<number>
): DecorationSet {
  const blocks = collectTopLevelBlocks(doc);
  if (blocks.length === 0) {
    return DecorationSet.empty;
  }

  const foldableRanges = computeFoldableHeadingRanges(blocks);
  if (foldableRanges.length === 0) {
    return DecorationSet.empty;
  }

  const hiddenPositions = computeHiddenBlockPositions(blocks, foldedPositions);
  const decorations: Decoration[] = [];

  for (let i = 0; i < foldableRanges.length; i++) {
    const range = foldableRanges[i];
    if (hiddenPositions.has(range.headingPos)) continue;

    const isFolded = foldedPositions.has(range.headingPos);
    decorations.push(
      Decoration.node(range.headingPos, range.headingPos + range.headingNodeSize, {
        class: isFolded ? 'heading-foldable heading-folded' : 'heading-foldable',
        'data-heading-folded': isFolded ? 'true' : 'false',
      })
    );

    const widgetPos = range.headingPos + 1;
    const capturedPos = range.headingPos;
    decorations.push(
      Decoration.widget(
        widgetPos,
        (view, getPos) => createFoldButton(view, getPos, capturedPos, isFolded),
        {
          side: -1,
          ignoreSelection: true,
          key: `hf-${capturedPos}-${isFolded ? 1 : 0}`,
        }
      )
    );
  }

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (!hiddenPositions.has(block.pos)) continue;

    decorations.push(
      Decoration.node(block.pos, block.pos + block.nodeSize, {
        class: 'heading-fold-hidden',
        'aria-hidden': 'true',
      })
    );
  }

  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty;
}

/**
 * Alterna o estado retraído/expandido de um título específico pela sua posição ProseMirror.
 */
export function toggleHeadingFold(editor: Editor | null, headingPos: number): void {
  if (!editor || editor.isDestroyed || !editor.view) return;
  const meta: HeadingFoldMeta = { type: 'toggle', pos: headingPos };
  const tr = editor.state.tr
    .setMeta(headingFoldPluginKey, meta)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}

/**
 * Expande automaticamente todos os títulos ancestrais retraídos que ocultam `targetPos`.
 * Retorna `true` se alguma seção foi expandida.
 */
export function expandFoldedHeadingsForPos(
  editor: Editor | null,
  targetPos: number
): boolean {
  if (!editor || editor.isDestroyed || !editor.view) return false;
  const pluginState = headingFoldPluginKey.getState(editor.state);
  if (!pluginState || pluginState.foldedPositions.size === 0) {
    return false;
  }

  const blocks = collectTopLevelBlocks(editor.state.doc);
  const ancestors = findAncestorFoldedHeadingsForPos(
    blocks,
    pluginState.foldedPositions,
    targetPos
  );
  if (ancestors.length === 0) {
    return false;
  }

  const meta: HeadingFoldMeta = { type: 'expandForPos', targetPos };
  const tr = editor.state.tr
    .setMeta(headingFoldPluginKey, meta)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
  return true;
}

/**
 * Restaura todas as seções para o estado padrão (expandidas).
 */
export function resetHeadingFolds(editor: Editor | null): void {
  if (!editor || editor.isDestroyed || !editor.view) return;
  const pluginState = headingFoldPluginKey.getState(editor.state);
  if (!pluginState || pluginState.foldedPositions.size === 0) {
    return;
  }

  const meta: HeadingFoldMeta = { type: 'reset' };
  const tr = editor.state.tr
    .setMeta(headingFoldPluginKey, meta)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}

export const HeadingFoldExtension = Extension.create({
  name: 'headingFold',

  addProseMirrorPlugins() {
    return [
      new Plugin<HeadingFoldPluginState>({
        key: headingFoldPluginKey,
        state: {
          init: (_config, state) => {
            const emptyFolded = new Set<number>();
            return {
              foldedPositions: emptyFolded,
              decorations: buildFoldDecorations(state.doc, emptyFolded),
            };
          },
          apply(tr, prev, _oldState, newState) {
            const meta = tr.getMeta(headingFoldPluginKey) as HeadingFoldMeta | undefined;

            if (meta?.type === 'reset') {
              const nextFolded = new Set<number>();
              return {
                foldedPositions: nextFolded,
                decorations: buildFoldDecorations(newState.doc, nextFolded),
              };
            }

            let nextFolded = prev.foldedPositions;
            let changed = false;

            if (tr.docChanged) {
              const mapped = new Set<number>();
              nextFolded.forEach((oldPos) => {
                const res = tr.mapping.mapResult(oldPos);
                if (!res.deleted) {
                  const nodeAtPos = newState.doc.nodeAt(res.pos);
                  if (nodeAtPos?.type?.name === 'heading') {
                    mapped.add(res.pos);
                  }
                }
              });
              nextFolded = mapped;
              changed = true;
            }

            if (meta?.type === 'toggle') {
              const updated = new Set<number>(nextFolded);
              if (updated.has(meta.pos)) {
                updated.delete(meta.pos);
              } else {
                updated.add(meta.pos);
              }
              nextFolded = updated;
              changed = true;
            } else if (meta?.type === 'expandForPos') {
              const blocks = collectTopLevelBlocks(newState.doc);
              const ancestors = findAncestorFoldedHeadingsForPos(
                blocks,
                nextFolded,
                meta.targetPos
              );
              if (ancestors.length > 0) {
                const updated = new Set<number>(nextFolded);
                for (let i = 0; i < ancestors.length; i++) {
                  updated.delete(ancestors[i]);
                }
                nextFolded = updated;
                changed = true;
              }
            }

            if (!changed) {
              return prev;
            }

            return {
              foldedPositions: nextFolded,
              decorations: buildFoldDecorations(newState.doc, nextFolded),
            };
          },
        },
        props: {
          decorations(state) {
            return headingFoldPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});
