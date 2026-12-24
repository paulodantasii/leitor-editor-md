import { Node, mergeAttributes, type Editor } from '@tiptap/core';
import { DOMParser as PMDOMParser, type Node as PMNode } from '@tiptap/pm/model';
import { EditorState, Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView, type NodeView } from '@tiptap/pm/view';
import {
  DOC_SECTION_NODE_NAME,
  SECTION_WINDOW_RADIUS,
  areNumberSetsEqual,
  collectSectionMetas,
  computeSectionWindow,
  estimateSectionHeightPx,
  findSectionIndexByViewportLine,
  findSectionIndexForPos,
  isDocVirtualized,
  partitionBlocksIntoSections,
  shouldVirtualizeBlockCount,
} from '../../services/sectionVirtualizationService';

export const sectionVirtualizationPluginKey =
  new PluginKey<SectionVirtualizationState>('sectionVirtualization');

export interface SectionVirtualizationState {
  readonly isVirtualized: boolean;
  readonly totalSections: number;
  readonly mountedIndices: ReadonlySet<number>;
  readonly mountAllForPrint: boolean;
  readonly decorations: DecorationSet;
}

type SectionVirtualizationMeta =
  | { readonly type: 'setWindow'; readonly mountedIndices: ReadonlySet<number> }
  | { readonly type: 'setPrintMountAll'; readonly enabled: boolean };

/**
 * Documento raiz compatível tanto com documentos planos (`block+`)
 * quanto com documentos grandes virtualizados em seções (`docSection+`).
 */
export const VirtualizedDocument = Node.create({
  name: 'doc',
  topNode: true,
  content: `(${DOC_SECTION_NODE_NAME} | block)+`,
});

const measuredHeightsByView = new WeakMap<EditorView, Map<string, number>>();

function getViewHeightMap(view: EditorView): Map<string, number> {
  let map = measuredHeightsByView.get(view);
  if (!map) {
    map = new Map<string, number>();
    measuredHeightsByView.set(view, map);
  }
  return map;
}

export function getMeasuredSectionHeight(
  view: EditorView,
  sectionId: string
): number | undefined {
  if (!sectionId) return undefined;
  return measuredHeightsByView.get(view)?.get(sectionId);
}

export function setMeasuredSectionHeight(
  view: EditorView,
  sectionId: string,
  heightPx: number
): void {
  if (!sectionId || !Number.isFinite(heightPx) || heightPx < 40) return;
  getViewHeightMap(view).set(sectionId, Math.round(heightPx));
}

export function clearMeasuredSectionHeights(editor: Editor | null): void {
  if (!editor || editor.isDestroyed || !editor.view) return;
  measuredHeightsByView.delete(editor.view);
}

function readMountedFlag(decorations: readonly Decoration[]): boolean {
  for (let i = 0; i < decorations.length; i++) {
    const deco = decorations[i] as any;
    const mountedAttr = deco?.type?.attrs?.['data-section-mounted'];
    if (mountedAttr === 'true') return true;
    if (mountedAttr === 'false') return false;
  }
  return true;
}

function buildSectionDecorations(
  doc: PMNode,
  mountedIndices: ReadonlySet<number>,
  mountAllForPrint: boolean
): DecorationSet {
  if (!isDocVirtualized(doc)) {
    return DecorationSet.empty;
  }

  const decorations: Decoration[] = [];
  let index = 0;

  doc.forEach((node, offset) => {
    if (node.type.name === DOC_SECTION_NODE_NAME) {
      const isMounted = mountAllForPrint || mountedIndices.has(index);
      decorations.push(
        Decoration.node(offset, offset + node.nodeSize, {
          'data-section-mounted': isMounted ? 'true' : 'false',
          'data-section-index': String(index),
        })
      );
      index += 1;
    }
  });

  return decorations.length > 0
    ? DecorationSet.create(doc, decorations)
    : DecorationSet.empty;
}

function createDocSectionNodeView(
  initialNode: PMNode,
  view: EditorView,
  _getPos: () => number | undefined,
  outerDecorations: readonly Decoration[]
): NodeView {
  let currentNode = initialNode;
  const sectionId = String(initialNode.attrs.sectionId || '');
  const isMounted = readMountedFlag(outerDecorations);

  const dom = document.createElement('div');
  dom.setAttribute('data-doc-section', sectionId);

  if (isMounted) {
    dom.className = 'pm-doc-section';
    return {
      dom,
      contentDOM: dom,
      update(updatedNode, updatedDecorations) {
        if (updatedNode.type !== currentNode.type) return false;
        const nextMounted = readMountedFlag(updatedDecorations);
        if (!nextMounted) {
          const measured = Math.round(dom.getBoundingClientRect().height);
          if (measured >= 40) {
            setMeasuredSectionHeight(view, sectionId, measured);
          }
          return false;
        }
        currentNode = updatedNode;
        return true;
      },
      ignoreMutation() {
        return false;
      },
      destroy() {
        const measured = Math.round(dom.getBoundingClientRect().height);
        if (measured >= 40) {
          setMeasuredSectionHeight(view, sectionId, measured);
        }
      },
    };
  }

  // Estado virtualizado (desmontado): SEM contentDOM -> zero filhos no DOM
  dom.className = 'pm-doc-section pm-doc-section-placeholder';
  dom.setAttribute('aria-hidden', 'true');
  dom.contentEditable = 'false';

  const applyPlaceholderHeight = (node: PMNode) => {
    const cached = getMeasuredSectionHeight(view, sectionId);
    const estimated = Math.max(120, Number(node.attrs.estimatedHeight) || 800);
    const heightPx = cached ?? estimated;
    dom.style.height = `${heightPx}px`;
  };
  applyPlaceholderHeight(currentNode);

  return {
    dom,
    update(updatedNode, updatedDecorations) {
      if (updatedNode.type !== currentNode.type) return false;
      const nextMounted = readMountedFlag(updatedDecorations);
      if (nextMounted) {
        return false;
      }
      currentNode = updatedNode;
      applyPlaceholderHeight(updatedNode);
      return true;
    },
    ignoreMutation() {
      return true;
    },
  };
}

function clampMountedIndices(
  indices: ReadonlySet<number>,
  totalSections: number
): ReadonlySet<number> {
  const result = new Set<number>();
  indices.forEach((idx) => {
    if (idx >= 0 && idx < totalSections) {
      result.add(idx);
    }
  });
  if (result.size === 0 && totalSections > 0) {
    result.add(0);
  }
  return result;
}

export const DocSectionExtension = Node.create({
  name: DOC_SECTION_NODE_NAME,
  content: 'block+',
  isolating: false,
  defining: false,
  selectable: false,

  addAttributes() {
    return {
      sectionId: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-doc-section') || '',
        renderHTML: (attrs) =>
          attrs.sectionId ? { 'data-doc-section': attrs.sectionId } : {},
      },
      estimatedHeight: {
        default: 800,
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-doc-section]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { class: 'pm-doc-section' }),
      0,
    ];
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          state.renderContent(node);
        },
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<SectionVirtualizationState>({
        key: sectionVirtualizationPluginKey,
        state: {
          init(_config, state) {
            const virtualized = isDocVirtualized(state.doc);
            if (!virtualized) {
              return {
                isVirtualized: false,
                totalSections: 0,
                mountedIndices: new Set<number>(),
                mountAllForPrint: false,
                decorations: DecorationSet.empty,
              };
            }

            const totalSections = state.doc.childCount;
            const mountedIndices = computeSectionWindow(
              0,
              totalSections,
              SECTION_WINDOW_RADIUS
            );
            return {
              isVirtualized: true,
              totalSections,
              mountedIndices,
              mountAllForPrint: false,
              decorations: buildSectionDecorations(state.doc, mountedIndices, false),
            };
          },

          apply(tr, prev, _oldState, newState) {
            const virtualized = isDocVirtualized(newState.doc);
            if (!virtualized) {
              if (!prev.isVirtualized) return prev;
              return {
                isVirtualized: false,
                totalSections: 0,
                mountedIndices: new Set<number>(),
                mountAllForPrint: false,
                decorations: DecorationSet.empty,
              };
            }

            const totalSections = newState.doc.childCount;
            let nextMounted = prev.mountedIndices;
            let nextPrintAll = prev.mountAllForPrint;
            let windowChanged = false;

            const meta = tr.getMeta(sectionVirtualizationPluginKey) as
              | SectionVirtualizationMeta
              | undefined;

            if (meta?.type === 'setWindow') {
              const clamped = clampMountedIndices(meta.mountedIndices, totalSections);
              if (!areNumberSetsEqual(clamped, nextMounted)) {
                nextMounted = clamped;
                windowChanged = true;
              }
            } else if (meta?.type === 'setPrintMountAll') {
              if (meta.enabled !== nextPrintAll) {
                nextPrintAll = meta.enabled;
                windowChanged = true;
              }
            }

            // Auto-monta a seção alvo em Undo/Redo/edição local (ignora Ctrl+A / seleções amplas)
            if (
              !meta &&
              !nextPrintAll &&
              (tr.selectionSet || tr.docChanged) &&
              totalSections > 0
            ) {
              const sections = collectSectionMetas(newState.doc);
              const fromIdx = findSectionIndexForPos(sections, newState.selection.from);
              const toIdx = findSectionIndexForPos(sections, newState.selection.to);

              if (fromIdx >= 0 && toIdx >= 0 && Math.abs(toIdx - fromIdx) <= 2) {
                if (!nextMounted.has(fromIdx) || !nextMounted.has(toIdx)) {
                  nextMounted = computeSectionWindow(
                    fromIdx,
                    totalSections,
                    SECTION_WINDOW_RADIUS,
                    [toIdx]
                  );
                  windowChanged = true;
                }
              }
            }

            if (
              prev.isVirtualized === virtualized &&
              prev.totalSections === totalSections &&
              !windowChanged &&
              !tr.docChanged
            ) {
              return prev;
            }

            const clampedFinal = clampMountedIndices(nextMounted, totalSections);
            return {
              isVirtualized: true,
              totalSections,
              mountedIndices: clampedFinal,
              mountAllForPrint: nextPrintAll,
              decorations: buildSectionDecorations(
                newState.doc,
                clampedFinal,
                nextPrintAll
              ),
            };
          },
        },
        props: {
          decorations(state) {
            return (
              sectionVirtualizationPluginKey.getState(state)?.decorations ??
              DecorationSet.empty
            );
          },
          nodeViews: {
            [DOC_SECTION_NODE_NAME]: createDocSectionNodeView,
          },
        },
      }),
    ];
  },
});

export function isEditorVirtualized(editor: Editor | null): boolean {
  if (!editor || editor.isDestroyed) return false;
  return Boolean(sectionVirtualizationPluginKey.getState(editor.state)?.isVirtualized);
}

export function getMountedSectionIndices(
  editor: Editor | null
): ReadonlySet<number> {
  if (!editor || editor.isDestroyed) return new Set<number>();
  return (
    sectionVirtualizationPluginKey.getState(editor.state)?.mountedIndices ??
    new Set<number>()
  );
}

/**
 * Carrega Markdown no editor fazendo parse off-DOM e particionando automaticamente
 * em nós `docSection` quando o documento ultrapassa o limiar de blocos.
 * Retorna `true` se o documento ficou virtualizado.
 */
export function loadMarkdownIntoEditor(
  editor: Editor,
  bodyMarkdown: string,
  initialCenterSection?: number
): boolean {
  const parser = (editor.storage as any)?.markdown?.parser;
  if (!parser || typeof parser.parse !== 'function') {
    editor.commands.setContent(bodyMarkdown, false);
    return false;
  }

  const html = parser.parse(bodyMarkdown);
  const tempDiv = document.createElement('div');
  tempDiv.innerHTML = typeof html === 'string' ? html : '';

  const pmParser = PMDOMParser.fromSchema(editor.schema);
  const rawDoc = pmParser.parse(tempDiv);
  const sectionNodeType = editor.schema.nodes[DOC_SECTION_NODE_NAME];

  let finalDoc = rawDoc;
  if (sectionNodeType && shouldVirtualizeBlockCount(rawDoc.childCount)) {
    const blocks: PMNode[] = [];
    rawDoc.forEach((child) => {
      blocks.push(child);
    });
    const groups = partitionBlocksIntoSections(blocks);
    const sectionNodes = groups.map((group, idx) =>
      sectionNodeType.create(
        {
          sectionId: `s-${idx}`,
          estimatedHeight: estimateSectionHeightPx(group),
        },
        group
      )
    );
    finalDoc = editor.schema.topNodeType.create(null, sectionNodes);
  }

  clearMeasuredSectionHeights(editor);

  const nextState = EditorState.create({
    doc: finalDoc,
    plugins: editor.state.plugins,
  });

  if (editor.view && !editor.isDestroyed) {
    editor.view.updateState(nextState);
  }

  const virtualized = isDocVirtualized(finalDoc);
  if (
    virtualized &&
    typeof initialCenterSection === 'number' &&
    initialCenterSection > 0
  ) {
    setMountedSectionWindow(
      editor,
      computeSectionWindow(
        initialCenterSection,
        finalDoc.childCount,
        SECTION_WINDOW_RADIUS
      )
    );
  }

  return virtualized;
}

export interface SetMountedWindowOptions {
  readonly compensateScroll?: boolean;
  readonly stickyTopPx?: number;
  readonly onDidMount?: () => void;
}

/**
 * Atualiza o conjunto de seções montadas no DOM. Quando `compensateScroll` está ativo,
 * preserva a posição visual da seção de referência antes do próximo paint.
 */
export function setMountedSectionWindow(
  editor: Editor | null,
  mountedIndices: ReadonlySet<number>,
  options?: SetMountedWindowOptions
): boolean {
  if (!editor || editor.isDestroyed || !editor.view) return false;

  const pluginState = sectionVirtualizationPluginKey.getState(editor.state);
  if (!pluginState || !pluginState.isVirtualized) return false;

  const nextClamped = clampMountedIndices(mountedIndices, pluginState.totalSections);
  if (areNumberSetsEqual(nextClamped, pluginState.mountedIndices)) {
    return false;
  }

  let didMountAny = false;
  nextClamped.forEach((idx) => {
    if (!pluginState.mountedIndices.has(idx)) {
      didMountAny = true;
    }
  });

  let anchorIndex = -1;
  let beforeTop = 0;

  if (options?.compensateScroll && typeof window !== 'undefined') {
    const stickyTop = options.stickyTopPx ?? 80;
    const sectionEls = editor.view.dom.querySelectorAll('.pm-doc-section');
    for (let i = 0; i < sectionEls.length; i++) {
      const el = sectionEls[i] as HTMLElement;
      const rect = el.getBoundingClientRect();
      if (rect.bottom > stickyTop) {
        const rawIdx = el.getAttribute('data-section-index');
        const parsedIdx = rawIdx !== null ? Number.parseInt(rawIdx, 10) : i;
        if (Number.isFinite(parsedIdx)) {
          anchorIndex = parsedIdx;
          beforeTop = rect.top;
          break;
        }
      }
    }
    document.documentElement.classList.add('scroll-restoring');
  }

  const meta: SectionVirtualizationMeta = {
    type: 'setWindow',
    mountedIndices: nextClamped,
  };
  const tr = editor.state.tr
    .setMeta(sectionVirtualizationPluginKey, meta)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);

  if (options?.compensateScroll && typeof window !== 'undefined') {
    if (anchorIndex >= 0) {
      const anchorEl = editor.view.dom.querySelector(
        `.pm-doc-section[data-section-index="${anchorIndex}"]`
      ) as HTMLElement | null;
      if (anchorEl) {
        const afterTop = anchorEl.getBoundingClientRect().top;
        const delta = Math.round(afterTop - beforeTop);
        if (Math.abs(delta) >= 1) {
          window.scrollBy({ top: delta, left: 0, behavior: 'instant' });
        }
      }
    }
    document.documentElement.classList.remove('scroll-restoring');
  }

  if (didMountAny) {
    options?.onDidMount?.();
  }

  return true;
}

/**
 * Pré-monta a seção que contém `pmPos`, mantendo opcionalmente as seções de origem
 * montadas durante o trajeto de uma rolagem suave programática.
 */
export function prepareSectionForPos(
  editor: Editor | null,
  pmPos: number,
  keepCurrentMounted = true
): { didChange: boolean; sectionIndex: number } {
  if (!editor || editor.isDestroyed) {
    return { didChange: false, sectionIndex: -1 };
  }
  const pluginState = sectionVirtualizationPluginKey.getState(editor.state);
  if (!pluginState || !pluginState.isVirtualized) {
    return { didChange: false, sectionIndex: -1 };
  }

  const sections = collectSectionMetas(editor.state.doc);
  const targetIndex = findSectionIndexForPos(sections, pmPos);
  if (targetIndex < 0) {
    return { didChange: false, sectionIndex: -1 };
  }

  const nextWindow = new Set<number>();
  if (keepCurrentMounted) {
    pluginState.mountedIndices.forEach((idx) => nextWindow.add(idx));
  }
  nextWindow.add(targetIndex);

  const didChange = setMountedSectionWindow(editor, nextWindow);
  return { didChange, sectionIndex: targetIndex };
}

/**
 * Pré-monta a seção que contém a coordenada vertical de documento `targetDocY`.
 */
export function prepareSectionForY(
  editor: Editor | null,
  targetDocY: number,
  keepCurrentMounted = true
): { didChange: boolean; sectionIndex: number } {
  if (!editor || editor.isDestroyed || !editor.view || typeof window === 'undefined') {
    return { didChange: false, sectionIndex: -1 };
  }
  const pluginState = sectionVirtualizationPluginKey.getState(editor.state);
  if (!pluginState || !pluginState.isVirtualized) {
    return { didChange: false, sectionIndex: -1 };
  }

  const sectionEls = editor.view.dom.querySelectorAll('.pm-doc-section');
  if (sectionEls.length === 0) {
    return { didChange: false, sectionIndex: -1 };
  }

  const scrollY = window.scrollY;
  const bounds: Array<{ top: number; bottom: number }> = [];
  for (let i = 0; i < sectionEls.length; i++) {
    const rect = (sectionEls[i] as HTMLElement).getBoundingClientRect();
    bounds.push({ top: rect.top + scrollY, bottom: rect.bottom + scrollY });
  }

  const targetIndex = findSectionIndexByViewportLine(bounds, targetDocY);
  if (targetIndex < 0) {
    return { didChange: false, sectionIndex: -1 };
  }

  const nextWindow = new Set<number>();
  if (keepCurrentMounted) {
    pluginState.mountedIndices.forEach((idx) => nextWindow.add(idx));
  }
  nextWindow.add(targetIndex);

  const didChange = setMountedSectionWindow(editor, nextWindow);
  return { didChange, sectionIndex: targetIndex };
}

/**
 * Monta todas as seções temporariamente para impressão / exportação PDF.
 */
export function setVirtualizationPrintMode(
  editor: Editor | null,
  enabled: boolean
): void {
  if (!editor || editor.isDestroyed || !editor.view) return;
  const pluginState = sectionVirtualizationPluginKey.getState(editor.state);
  if (!pluginState || !pluginState.isVirtualized) return;
  if (pluginState.mountAllForPrint === enabled) return;

  const meta: SectionVirtualizationMeta = {
    type: 'setPrintMountAll',
    enabled,
  };
  const tr = editor.state.tr
    .setMeta(sectionVirtualizationPluginKey, meta)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}
