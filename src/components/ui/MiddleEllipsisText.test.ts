import { describe, expect, it } from 'vitest';
import { computeExpandableMetrics } from './MiddleEllipsisText';

describe('computeExpandableMetrics', () => {
  it('marks short single-line text as not truncated', () => {
    const result = computeExpandableMetrics({
      headScrollWidth: 120,
      headClientWidth: 120,
      collapsedHeight: 16,
      expandedHeight: 16,
    });

    expect(result).toEqual({
      isTruncated: false,
      collapsedHeight: 16,
      expandedHeight: 16,
    });
  });

  it('marks overflowing text with taller expanded height as truncated', () => {
    const result = computeExpandableMetrics({
      headScrollWidth: 280,
      headClientWidth: 180,
      collapsedHeight: 16.2,
      expandedHeight: 32.4,
    });

    expect(result).toEqual({
      isTruncated: true,
      collapsedHeight: 17,
      expandedHeight: 33,
    });
  });

  it('marks text as truncated when expandedHeight exceeds collapsedHeight by more than 4px', () => {
    const result = computeExpandableMetrics({
      headScrollWidth: 150,
      headClientWidth: 150,
      collapsedHeight: 18,
      expandedHeight: 36,
    });

    expect(result).toEqual({
      isTruncated: true,
      collapsedHeight: 18,
      expandedHeight: 36,
    });
  });

  it('returns not truncated when expandedHeight is not taller than collapsedHeight', () => {
    const result = computeExpandableMetrics({
      headScrollWidth: 250,
      headClientWidth: 150,
      collapsedHeight: 16,
      expandedHeight: 16,
    });

    expect(result).toEqual({
      isTruncated: false,
      collapsedHeight: 16,
      expandedHeight: 16,
    });
  });

  it('returns not truncated when collapsedHeight is 0 (hidden/unmounted)', () => {
    const result = computeExpandableMetrics({
      headScrollWidth: 250,
      headClientWidth: 150,
      collapsedHeight: 0,
      expandedHeight: 32,
    });

    expect(result).toEqual({
      isTruncated: false,
      collapsedHeight: 0,
      expandedHeight: 32,
    });
  });
});
