import { DOC_SECTION_NODE_NAME } from './sectionVirtualizationService';

export interface TopLevelBlockInfo {
  readonly pos: number;
  readonly nodeSize: number;
  readonly typeName: string;
  readonly headingLevel: number | null;
}

export interface FoldableHeadingRange {
  readonly headingPos: number;
  readonly headingNodeSize: number;
  readonly level: number;
  readonly endBlockIndex: number;
  readonly hiddenBlockCount: number;
}

/**
 * Coleta os blocos lógicos de nível raiz de um documento ProseMirror (descendo um nível
 * quando agrupados em `docSection`), preservando a posição exata no ProseMirror.
 */
export function collectTopLevelBlocks(doc: any): ReadonlyArray<TopLevelBlockInfo> {
  if (!doc || typeof doc.forEach !== 'function') {
    return [];
  }

  const pushBlock = (blocks: TopLevelBlockInfo[], node: any, pos: number) => {
    const typeName = String(node?.type?.name ?? '');
    let headingLevel: number | null = null;
    if (typeName === 'heading') {
      const rawLevel = Number(node?.attrs?.level) || 1;
      headingLevel = Math.min(6, Math.max(1, rawLevel));
    }

    blocks.push({
      pos,
      nodeSize: Number(node?.nodeSize ?? 0),
      typeName,
      headingLevel,
    });
  };

  const blocks: TopLevelBlockInfo[] = [];
  doc.forEach((node: any, offset: number) => {
    if (node?.type?.name === DOC_SECTION_NODE_NAME && typeof node.forEach === 'function') {
      node.forEach((child: any, childOffset: number) => {
        pushBlock(blocks, child, offset + 1 + childOffset);
      });
      return;
    }

    pushBlock(blocks, node, offset);
  });

  return blocks;
}

/**
 * Calcula todos os títulos que possuem pelo menos um bloco subordinado abaixo deles
 * até o próximo título de nível igual ou superior (ou o fim do documento).
 */
export function computeFoldableHeadingRanges(
  blocks: ReadonlyArray<TopLevelBlockInfo>
): ReadonlyArray<FoldableHeadingRange> {
  const ranges: FoldableHeadingRange[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.headingLevel === null) continue;

    const targetLevel = block.headingLevel;
    let endBlockIndex = blocks.length - 1;

    for (let j = i + 1; j < blocks.length; j++) {
      const candidate = blocks[j];
      if (candidate.headingLevel !== null && candidate.headingLevel <= targetLevel) {
        endBlockIndex = j - 1;
        break;
      }
    }

    const hiddenBlockCount = Math.max(0, endBlockIndex - i);
    if (hiddenBlockCount > 0) {
      ranges.push({
        headingPos: block.pos,
        headingNodeSize: block.nodeSize,
        level: targetLevel,
        endBlockIndex,
        hiddenBlockCount,
      });
    }
  }

  return ranges;
}

/**
 * Retorna um novo conjunto com as posições dos blocos ocultados por quaisquer títulos retraídos,
 * preservando estados independentes de subtítulos aninhados.
 */
export function computeHiddenBlockPositions(
  blocks: ReadonlyArray<TopLevelBlockInfo>,
  foldedHeadingPositions: ReadonlySet<number>
): ReadonlySet<number> {
  const hidden = new Set<number>();
  if (blocks.length === 0 || foldedHeadingPositions.size === 0) {
    return hidden;
  }

  const ranges = computeFoldableHeadingRanges(blocks);
  const rangeByHeadingPos = new Map<number, FoldableHeadingRange>();
  for (let i = 0; i < ranges.length; i++) {
    rangeByHeadingPos.set(ranges[i].headingPos, ranges[i]);
  }

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (!foldedHeadingPositions.has(block.pos)) continue;

    const range = rangeByHeadingPos.get(block.pos);
    if (!range) continue;

    for (let j = i + 1; j <= range.endBlockIndex; j++) {
      hidden.add(blocks[j].pos);
    }
  }

  return hidden;
}

/**
 * Encontra os títulos retraídos cujas seções ocultam o bloco que contém `targetPos`.
 * Não inclui o próprio título quando `targetPos` aponta para dentro dele mesmo.
 */
export function findAncestorFoldedHeadingsForPos(
  blocks: ReadonlyArray<TopLevelBlockInfo>,
  foldedHeadingPositions: ReadonlySet<number>,
  targetPos: number
): ReadonlyArray<number> {
  if (blocks.length === 0 || foldedHeadingPositions.size === 0) {
    return [];
  }

  const firstBlock = blocks[0];
  const lastBlock = blocks[blocks.length - 1];
  const minPos = firstBlock.pos;
  const maxPos = Math.max(minPos, lastBlock.pos + lastBlock.nodeSize - 1);
  const clampedPos = Math.max(minPos, Math.min(targetPos, maxPos));

  let targetBlockIndex = -1;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (clampedPos >= b.pos && clampedPos < b.pos + b.nodeSize) {
      targetBlockIndex = i;
      break;
    }
  }

  if (targetBlockIndex === -1) {
    return [];
  }

  const ranges = computeFoldableHeadingRanges(blocks);
  const rangeByHeadingPos = new Map<number, FoldableHeadingRange>();
  for (let i = 0; i < ranges.length; i++) {
    rangeByHeadingPos.set(ranges[i].headingPos, ranges[i]);
  }

  const ancestors: number[] = [];
  for (let i = 0; i < targetBlockIndex; i++) {
    const b = blocks[i];
    if (!foldedHeadingPositions.has(b.pos)) continue;

    const range = rangeByHeadingPos.get(b.pos);
    if (range && targetBlockIndex <= range.endBlockIndex) {
      ancestors.push(b.pos);
    }
  }

  return ancestors;
}
