import { describe, it, expect } from 'vitest';
import {
  TopLevelBlockInfo,
  collectTopLevelBlocks,
  computeFoldableHeadingRanges,
  computeHiddenBlockPositions,
  findAncestorFoldedHeadingsForPos,
} from './headingFoldService';

function makeBlocks(
  specs: ReadonlyArray<{ type: 'heading'; level: number; size?: number } | { type: 'paragraph' | 'codeBlock'; size?: number }>
): ReadonlyArray<TopLevelBlockInfo> {
  let cursor = 0;
  return specs.map((spec) => {
    const nodeSize = spec.size ?? 10;
    const block: TopLevelBlockInfo = {
      pos: cursor,
      nodeSize,
      typeName: spec.type,
      headingLevel: spec.type === 'heading' ? spec.level : null,
    };
    cursor += nodeSize;
    return block;
  });
}

describe('headingFoldService', () => {
  it('collectTopLevelBlocks extrai posições, tamanhos e níveis de título do doc ProseMirror', () => {
    const children = [
      { type: { name: 'heading' }, attrs: { level: 1 }, nodeSize: 12 },
      { type: { name: 'paragraph' }, attrs: {}, nodeSize: 20 },
      { type: { name: 'heading' }, attrs: { level: 9 }, nodeSize: 8 },
    ];
    const fakeDoc = {
      forEach: (cb: (node: any, offset: number) => void) => {
        let offset = 0;
        for (const child of children) {
          cb(child, offset);
          offset += child.nodeSize;
        }
      },
    };

    expect(collectTopLevelBlocks(fakeDoc)).toEqual([
      { pos: 0, nodeSize: 12, typeName: 'heading', headingLevel: 1 },
      { pos: 12, nodeSize: 20, typeName: 'paragraph', headingLevel: null },
      { pos: 32, nodeSize: 8, typeName: 'heading', headingLevel: 6 },
    ]);
    expect(collectTopLevelBlocks(null)).toEqual([]);
  });

  it('computeFoldableHeadingRanges respeita hierarquia H1-H6 e ignora títulos sem conteúdo abaixo', () => {
    const blocks = makeBlocks([
      { type: 'heading', level: 1 }, // idx 0 (pos 0) -> vai até idx 4 (antes do próximo H1)
      { type: 'paragraph' },         // idx 1 (pos 10)
      { type: 'heading', level: 2 }, // idx 2 (pos 20) -> vai até idx 4
      { type: 'heading', level: 3 }, // idx 3 (pos 30) -> vai até idx 4
      { type: 'paragraph' },         // idx 4 (pos 40)
      { type: 'heading', level: 1 }, // idx 5 (pos 50) -> seguido imediatamente de H1, não dobrável
      { type: 'heading', level: 1 }, // idx 6 (pos 60) -> último bloco do doc, não dobrável
    ]);

    const ranges = computeFoldableHeadingRanges(blocks);
    expect(ranges).toEqual([
      { headingPos: 0, headingNodeSize: 10, level: 1, endBlockIndex: 4, hiddenBlockCount: 4 },
      { headingPos: 20, headingNodeSize: 10, level: 2, endBlockIndex: 4, hiddenBlockCount: 2 },
      { headingPos: 30, headingNodeSize: 10, level: 3, endBlockIndex: 4, hiddenBlockCount: 1 },
    ]);
  });

  it('preserva estado de subtítulos retraídos ao retrair e reexpandir um título pai', () => {
    const blocks = makeBlocks([
      { type: 'heading', level: 1 }, // pos 0
      { type: 'paragraph' },         // pos 10
      { type: 'heading', level: 2 }, // pos 20
      { type: 'paragraph' },         // pos 30
      { type: 'heading', level: 3 }, // pos 40
      { type: 'codeBlock' },         // pos 50
      { type: 'heading', level: 2 }, // pos 60
      { type: 'paragraph' },         // pos 70
    ]);

    // H3 (pos 40) já está retraído; depois H2 (pos 20) também é retraído
    const bothFolded = new Set<number>([20, 40]);
    const hiddenWithBoth = computeHiddenBlockPositions(blocks, bothFolded);
    expect(Array.from(hiddenWithBoth).sort((a, b) => a - b)).toEqual([30, 40, 50]);

    // Ao reexpandir H2 (pos 20), H3 (pos 40) permanece retraído e seu bloco (pos 50) continua oculto
    const onlyH3Folded = new Set<number>([40]);
    const hiddenAfterUnfoldH2 = computeHiddenBlockPositions(blocks, onlyH3Folded);
    expect(Array.from(hiddenAfterUnfoldH2)).toEqual([50]);
  });

  it('findAncestorFoldedHeadingsForPos retorna todos os ancestrais retraídos sem incluir o próprio título alvo', () => {
    const blocks = makeBlocks([
      { type: 'heading', level: 1 }, // pos 0
      { type: 'heading', level: 2 }, // pos 10
      { type: 'heading', level: 3 }, // pos 20
      { type: 'paragraph' },         // pos 30
    ]);

    const folded = new Set<number>([0, 10, 20]);

    // Alvo dentro do parágrafo (pos 33): todos os 3 ancestrais estão ocultando esse bloco
    expect(findAncestorFoldedHeadingsForPos(blocks, folded, 33)).toEqual([0, 10, 20]);

    // Alvo no próprio H2 (pos 12): apenas H1 (pos 0) oculta H2; H2 não se auto-oculta
    expect(findAncestorFoldedHeadingsForPos(blocks, folded, 12)).toEqual([0]);

    // Alvo no H1 raiz (pos 2): nenhum ancestral
    expect(findAncestorFoldedHeadingsForPos(blocks, folded, 2)).toEqual([]);
  });

  it('collectTopLevelBlocks desce em nós docSection preservando a posição ProseMirror exata', () => {
    const section0Children = [
      { type: { name: 'heading' }, attrs: { level: 1 }, nodeSize: 12 },
      { type: { name: 'paragraph' }, attrs: {}, nodeSize: 18 },
    ];
    const section1Children = [
      { type: { name: 'heading' }, attrs: { level: 2 }, nodeSize: 10 },
      { type: { name: 'paragraph' }, attrs: {}, nodeSize: 14 },
    ];
    const sections = [
      {
        type: { name: 'docSection' },
        nodeSize: 32, // 1 + 12 + 18 + 1
        forEach: (cb: (n: any, off: number) => void) => {
          let off = 0;
          for (const c of section0Children) {
            cb(c, off);
            off += c.nodeSize;
          }
        },
      },
      {
        type: { name: 'docSection' },
        nodeSize: 26, // 1 + 10 + 14 + 1
        forEach: (cb: (n: any, off: number) => void) => {
          let off = 0;
          for (const c of section1Children) {
            cb(c, off);
            off += c.nodeSize;
          }
        },
      },
    ];

    const fakeDoc = {
      forEach: (cb: (n: any, off: number) => void) => {
        let off = 0;
        for (const s of sections) {
          cb(s, off);
          off += s.nodeSize;
        }
      },
    };

    expect(collectTopLevelBlocks(fakeDoc)).toEqual([
      { pos: 1, nodeSize: 12, typeName: 'heading', headingLevel: 1 },
      { pos: 13, nodeSize: 18, typeName: 'paragraph', headingLevel: null },
      { pos: 33, nodeSize: 10, typeName: 'heading', headingLevel: 2 },
      { pos: 43, nodeSize: 14, typeName: 'paragraph', headingLevel: null },
    ]);
  });
});
