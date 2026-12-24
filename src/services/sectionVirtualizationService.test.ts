import { describe, expect, it } from 'vitest';
import {
  MAX_BLOCKS_PER_SECTION,
  MIN_BLOCKS_PER_SECTION,
  VIRTUALIZE_BLOCK_THRESHOLD,
  areNumberSetsEqual,
  collectSectionMetas,
  computeSectionWindow,
  estimateSectionHeightPx,
  findSectionIndexByViewportLine,
  findSectionIndexForPos,
  partitionBlocksIntoSections,
  shouldVirtualizeBlockCount,
} from './sectionVirtualizationService';

function makeFakeParagraph(id: number, textLen = 120) {
  return {
    type: { name: 'paragraph' },
    attrs: {},
    id,
    textContent: 'a'.repeat(textLen),
  };
}

function makeFakeHeading(id: number, level = 2, textLen = 30) {
  return {
    type: { name: 'heading' },
    attrs: { level },
    id,
    textContent: 'H'.repeat(textLen),
  };
}

describe('sectionVirtualizationService', () => {
  it('only enables virtualization above VIRTUALIZE_BLOCK_THRESHOLD', () => {
    expect(shouldVirtualizeBlockCount(0)).toBe(false);
    expect(shouldVirtualizeBlockCount(VIRTUALIZE_BLOCK_THRESHOLD)).toBe(false);
    expect(shouldVirtualizeBlockCount(VIRTUALIZE_BLOCK_THRESHOLD + 1)).toBe(true);
  });

  it('keeps blocks flat when below threshold and preserves exact block order when partitioned', () => {
    const small = Array.from({ length: 50 }, (_, i) => makeFakeParagraph(i));
    expect(partitionBlocksIntoSections(small)).toEqual([small]);

    const large = Array.from({ length: 520 }, (_, i) =>
      i === 115 || i === 235 || i === 360
        ? makeFakeHeading(i, 3)
        : makeFakeParagraph(i)
    );
    const sections = partitionBlocksIntoSections(large);
    expect(sections.length).toBeGreaterThanOrEqual(4);

    // Nenhum bloco perdido ou duplicado
    const flattened = sections.flat();
    expect(flattened).toHaveLength(large.length);
    for (let i = 0; i < large.length; i++) {
      expect(flattened[i]).toBe(large[i]);
    }

    // Preferiu quebrar antes dos headings H3 próximos do alvo
    expect(sections[1][0]).toBe(large[115]);
    expect(sections[2][0]).toBe(large[235]);
    expect(sections[3][0]).toBe(large[360]);

    for (let i = 0; i < sections.length - 1; i++) {
      expect(sections[i].length).toBeGreaterThanOrEqual(MIN_BLOCKS_PER_SECTION);
      expect(sections[i].length).toBeLessThanOrEqual(MAX_BLOCKS_PER_SECTION);
    }
  });

  it('estimates positive section heights with safe minimum', () => {
    expect(estimateSectionHeightPx([])).toBeGreaterThanOrEqual(120);
    const height = estimateSectionHeightPx([
      makeFakeHeading(1, 1, 50),
      makeFakeParagraph(2, 250),
      { type: { name: 'horizontalRule' }, textContent: '' },
    ]);
    expect(height).toBeGreaterThan(200);
  });

  it('maps ProseMirror positions to section indices via binary search', () => {
    const fakeSections = [
      { type: { name: 'docSection' }, attrs: { sectionId: 's-0', estimatedHeight: 500 }, nodeSize: 100 },
      { type: { name: 'docSection' }, attrs: { sectionId: 's-1', estimatedHeight: 600 }, nodeSize: 150 },
      { type: { name: 'docSection' }, attrs: { sectionId: 's-2', estimatedHeight: 700 }, nodeSize: 120 },
    ];
    const fakeDoc = {
      childCount: fakeSections.length,
      child: (i: number) => fakeSections[i],
      forEach: (cb: (node: any, offset: number) => void) => {
        let offset = 0;
        for (const s of fakeSections) {
          cb(s, offset);
          offset += s.nodeSize;
        }
      },
    };

    const metas = collectSectionMetas(fakeDoc);
    expect(metas).toHaveLength(3);
    expect(findSectionIndexForPos(metas, 0)).toBe(0);
    expect(findSectionIndexForPos(metas, 99)).toBe(0);
    expect(findSectionIndexForPos(metas, 100)).toBe(1);
    expect(findSectionIndexForPos(metas, 249)).toBe(1);
    expect(findSectionIndexForPos(metas, 250)).toBe(2);
    expect(findSectionIndexForPos(metas, 9999)).toBe(2);
  });

  it('computes clamped section windows and supports equality checks', () => {
    const startWindow = computeSectionWindow(0, 10, 1);
    expect(Array.from(startWindow)).toEqual([0, 1]);

    const midWindow = computeSectionWindow(5, 10, 1, [9]);
    expect(Array.from(midWindow).sort((a, b) => a - b)).toEqual([4, 5, 6, 9]);

    const endWindow = computeSectionWindow(9, 10, 1);
    expect(Array.from(endWindow).sort((a, b) => a - b)).toEqual([8, 9]);

    expect(areNumberSetsEqual(startWindow, new Set([0, 1]))).toBe(true);
    expect(areNumberSetsEqual(startWindow, midWindow)).toBe(false);
  });

  it('finds section index intersecting viewport reading line', () => {
    const bounds = [
      { top: -2000, bottom: -500 },
      { top: -500, bottom: 900 },
      { top: 900, bottom: 2400 },
    ];
    expect(findSectionIndexByViewportLine(bounds, -3000)).toBe(0);
    expect(findSectionIndexByViewportLine(bounds, 100)).toBe(1);
    expect(findSectionIndexByViewportLine(bounds, 1500)).toBe(2);
    expect(findSectionIndexByViewportLine(bounds, 5000)).toBe(2);
    expect(findSectionIndexByViewportLine([], 100)).toBe(-1);
  });
});
