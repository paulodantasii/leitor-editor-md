export const DOC_SECTION_NODE_NAME = 'docSection';
export const VIRTUALIZE_BLOCK_THRESHOLD = 300;
export const TARGET_BLOCKS_PER_SECTION = 120;
export const MIN_BLOCKS_PER_SECTION = 80;
export const MAX_BLOCKS_PER_SECTION = 180;
export const SECTION_WINDOW_RADIUS = 1;

const ESTIMATED_CHARS_PER_LINE = 85;
const ESTIMATED_LINE_HEIGHT_PX = 27;
const MIN_SECTION_HEIGHT_PX = 120;

export interface SectionMeta {
  readonly index: number;
  readonly sectionId: string;
  readonly pos: number;
  readonly nodeSize: number;
  readonly estimatedHeight: number;
}

export interface SectionViewportBounds {
  readonly top: number;
  readonly bottom: number;
}

/**
 * Indica se a quantidade de blocos de primeiro nível justifica ativar a virtualização por seções.
 */
export function shouldVirtualizeBlockCount(blockCount: number): boolean {
  return Number.isFinite(blockCount) && blockCount > VIRTUALIZE_BLOCK_THRESHOLD;
}

/**
 * Indica se o documento ProseMirror atual está particionado em nós `docSection`.
 */
export function isDocVirtualized(doc: any): boolean {
  if (!doc || typeof doc.childCount !== 'number' || doc.childCount <= 0) {
    return false;
  }
  const firstChild = typeof doc.child === 'function' ? doc.child(0) : null;
  return firstChild?.type?.name === DOC_SECTION_NODE_NAME;
}

function getSafeTextLength(node: any): number {
  if (!node) return 0;
  if (typeof node.textContent === 'string') {
    return node.textContent.length;
  }
  return 0;
}

function estimateLines(textLen: number, charsPerLine = ESTIMATED_CHARS_PER_LINE): number {
  if (textLen <= 0) return 1;
  return Math.max(1, Math.ceil(textLen / charsPerLine));
}

/**
 * Estima a altura renderizada (em pixels) de um bloco ProseMirror de primeiro nível
 * para que placeholders de seções ainda não medidas mantenham barra de rolagem estável.
 */
export function estimateBlockHeightPx(node: any): number {
  const typeName = String(node?.type?.name ?? '');

  if (typeName === 'horizontalRule') {
    return 48;
  }

  if (typeName === 'heading') {
    const rawLevel = Number(node?.attrs?.level) || 2;
    const level = Math.min(6, Math.max(1, rawLevel));
    const lines = estimateLines(getSafeTextLength(node), 65);
    const lineHeight = level === 1 ? 36 : level === 2 ? 32 : 28;
    return lines * lineHeight + 22;
  }

  if (typeName === 'bulletList' || typeName === 'orderedList') {
    let total = 16;
    if (typeof node.forEach === 'function') {
      node.forEach((child: any) => {
        total += Math.max(30, estimateLines(getSafeTextLength(child), 80) * 26 + 6);
      });
      return total;
    }
    return Math.max(40, estimateLines(getSafeTextLength(node), 80) * 28 + 16);
  }

  if (typeName === 'blockquote') {
    const lines = estimateLines(getSafeTextLength(node), 78);
    return lines * ESTIMATED_LINE_HEIGHT_PX + 48;
  }

  if (typeName === 'codeBlock') {
    const text = typeof node?.textContent === 'string' ? node.textContent : '';
    const lineCount = text.length > 0 ? text.split('\n').length : 1;
    const cappedLines = Math.min(lineCount, 12);
    return cappedLines * 24 + 44;
  }

  if (typeName === 'table') {
    const rowCount = typeof node?.childCount === 'number' && node.childCount > 0 ? node.childCount : 3;
    return rowCount * 42 + 32;
  }

  if (typeName === 'paragraph') {
    const lines = estimateLines(getSafeTextLength(node), ESTIMATED_CHARS_PER_LINE);
    return lines * ESTIMATED_LINE_HEIGHT_PX + 20;
  }

  return 40;
}

/**
 * Soma as alturas estimadas de todos os blocos de uma seção, com piso mínimo seguro.
 */
export function estimateSectionHeightPx(blocks: ReadonlyArray<any>): number {
  if (!blocks || blocks.length === 0) {
    return MIN_SECTION_HEIGHT_PX;
  }
  let total = 0;
  for (let i = 0; i < blocks.length; i++) {
    total += estimateBlockHeightPx(blocks[i]);
  }
  return Math.max(MIN_SECTION_HEIGHT_PX, Math.round(total));
}

function isPreferredHeadingBreak(node: any): boolean {
  if (node?.type?.name !== 'heading') return false;
  const level = Number(node?.attrs?.level) || 6;
  return level >= 1 && level <= 4;
}

/**
 * Particiona uma lista linear de blocos em grupos equilibrados (~80–180 blocos),
 * preferindo quebrar imediatamente antes de títulos H1–H4 próximos ao alvo.
 * Preserva 100% dos blocos na ordem original sem perda nem duplicação.
 */
export function partitionBlocksIntoSections<T = any>(
  blocks: ReadonlyArray<T>
): ReadonlyArray<ReadonlyArray<T>> {
  const total = blocks.length;
  if (total === 0) return [];
  if (!shouldVirtualizeBlockCount(total)) {
    return [blocks];
  }

  const sections: T[][] = [];
  let start = 0;

  while (start < total) {
    const remaining = total - start;
    if (remaining <= MAX_BLOCKS_PER_SECTION) {
      sections.push(blocks.slice(start));
      break;
    }

    const minEnd = start + MIN_BLOCKS_PER_SECTION;
    const targetEnd = start + TARGET_BLOCKS_PER_SECTION;
    const maxEnd = Math.min(total, start + MAX_BLOCKS_PER_SECTION);

    let bestBreak = -1;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (let idx = minEnd; idx <= maxEnd; idx++) {
      if (idx < total && isPreferredHeadingBreak(blocks[idx])) {
        const dist = Math.abs(idx - targetEnd);
        if (dist < bestDistance) {
          bestDistance = dist;
          bestBreak = idx;
        }
      }
    }

    const end = bestBreak !== -1 ? bestBreak : Math.min(total, targetEnd);
    sections.push(blocks.slice(start, end));
    start = end;
  }

  // Funde um eventual rabo muito curto (< 40 blocos) com a seção anterior se couber com folga
  if (sections.length >= 2) {
    const last = sections[sections.length - 1];
    const prev = sections[sections.length - 2];
    if (last.length < 40 && prev.length + last.length <= MAX_BLOCKS_PER_SECTION + 40) {
      sections[sections.length - 2] = [...prev, ...last];
      sections.pop();
    }
  }

  return sections;
}

/**
 * Coleta metadados posicionais de cada `docSection` filho direto de `doc`.
 */
export function collectSectionMetas(doc: any): ReadonlyArray<SectionMeta> {
  if (!isDocVirtualized(doc) || typeof doc.forEach !== 'function') {
    return [];
  }

  const metas: SectionMeta[] = [];
  let index = 0;

  doc.forEach((node: any, offset: number) => {
    if (node?.type?.name === DOC_SECTION_NODE_NAME) {
      metas.push({
        index,
        sectionId: String(node.attrs?.sectionId ?? `s-${index}`),
        pos: offset,
        nodeSize: Number(node.nodeSize ?? 0),
        estimatedHeight: Math.max(
          MIN_SECTION_HEIGHT_PX,
          Number(node.attrs?.estimatedHeight) || 800
        ),
      });
      index += 1;
    }
  });

  return metas;
}

/**
 * Retorna o índice da seção que contém a posição ProseMirror `pmPos`.
 */
export function findSectionIndexForPos(
  sections: ReadonlyArray<SectionMeta>,
  pmPos: number
): number {
  const count = sections.length;
  if (count === 0) return -1;
  if (pmPos <= sections[0].pos) return 0;

  const last = sections[count - 1];
  if (pmPos >= last.pos + last.nodeSize) return count - 1;

  let low = 0;
  let high = count - 1;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    const sec = sections[mid];
    const end = sec.pos + sec.nodeSize;

    if (pmPos < sec.pos) {
      high = mid - 1;
    } else if (pmPos >= end) {
      low = mid + 1;
    } else {
      return mid;
    }
  }

  return Math.max(0, Math.min(count - 1, low));
}

/**
 * Calcula o conjunto imutável de índices de seções que devem permanecer montadas no DOM.
 */
export function computeSectionWindow(
  centerIndex: number,
  totalSections: number,
  radius: number = SECTION_WINDOW_RADIUS,
  extraPinned?: ReadonlyArray<number>
): ReadonlySet<number> {
  const result = new Set<number>();
  if (totalSections <= 0) return result;

  const safeCenter = Math.max(0, Math.min(totalSections - 1, Math.round(centerIndex)));
  const safeRadius = Math.max(0, Math.round(radius));
  const start = Math.max(0, safeCenter - safeRadius);
  const end = Math.min(totalSections - 1, safeCenter + safeRadius);

  for (let i = start; i <= end; i++) {
    result.add(i);
  }

  if (extraPinned) {
    for (let i = 0; i < extraPinned.length; i++) {
      const idx = Math.round(extraPinned[i]);
      if (idx >= 0 && idx < totalSections) {
        result.add(idx);
      }
    }
  }

  return result;
}

/**
 * Compara se dois conjuntos numéricos contêm exatamente os mesmos elementos.
 */
export function areNumberSetsEqual(
  a: ReadonlySet<number>,
  b: ReadonlySet<number>
): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
}

/**
 * Encontra qual seção intersecta a linha vertical `lineY` (em coordenadas de viewport),
 * usando busca binária sobre os limites ordenados `[{ top, bottom }]`.
 */
export function findSectionIndexByViewportLine(
  sectionBounds: ReadonlyArray<SectionViewportBounds>,
  lineY: number
): number {
  const count = sectionBounds.length;
  if (count === 0) return -1;
  if (lineY <= sectionBounds[0].bottom) return 0;
  if (lineY >= sectionBounds[count - 1].top) return count - 1;

  let low = 0;
  let high = count - 1;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    const bound = sectionBounds[mid];
    if (lineY < bound.top) {
      high = mid - 1;
    } else if (lineY > bound.bottom) {
      low = mid + 1;
    } else {
      return mid;
    }
  }

  return Math.max(0, Math.min(count - 1, low));
}
