import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SCROLL_RETURN_DISMISS_SCROLL_PX,
  SCROLL_RETURN_MIN_JUMP_PX,
  computeScrollReturnDirection,
  dismissScrollReturn,
  getScrollReturnSnapshot,
  normalizeScrollCoord,
  recordScrollJump,
  resetScrollReturnServiceForTests,
  shouldDismissByScrollDistance,
  shouldOfferScrollReturn,
  subscribeScrollReturn,
  triggerScrollReturn,
} from './scrollReturnService';

const notifyJumpMock = vi.hoisted(() => vi.fn());

vi.mock('./readingPaceService', () => ({
  notifyReadingPaceProgrammaticJump: notifyJumpMock,
}));

describe('scrollReturnService', () => {
  beforeEach(() => {
    resetScrollReturnServiceForTests();
    notifyJumpMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('normalizeScrollCoord', () => {
    it('clamps negative and non-finite values to 0 and rounds decimals', () => {
      expect(normalizeScrollCoord(-50)).toBe(0);
      expect(normalizeScrollCoord(Number.NaN)).toBe(0);
      expect(normalizeScrollCoord(Number.POSITIVE_INFINITY)).toBe(0);
      expect(normalizeScrollCoord(123.6)).toBe(124);
    });
  });

  describe('shouldOfferScrollReturn', () => {
    it('rejects jumps smaller than the minimum threshold', () => {
      expect(shouldOfferScrollReturn(100, 100 + SCROLL_RETURN_MIN_JUMP_PX - 1)).toBe(false);
      expect(shouldOfferScrollReturn(500, 500 - (SCROLL_RETURN_MIN_JUMP_PX - 1))).toBe(false);
    });

    it('accepts jumps at or above the minimum threshold in both directions', () => {
      expect(shouldOfferScrollReturn(100, 100 + SCROLL_RETURN_MIN_JUMP_PX)).toBe(true);
      expect(shouldOfferScrollReturn(500, 500 - SCROLL_RETURN_MIN_JUMP_PX)).toBe(true);
      expect(shouldOfferScrollReturn(-20, 150)).toBe(true);
    });
  });

  describe('computeScrollReturnDirection', () => {
    it('returns up when jump moved down and down when jump moved up', () => {
      expect(computeScrollReturnDirection(100, 900)).toBe('up');
      expect(computeScrollReturnDirection(900, 100)).toBe('down');
    });
  });

  describe('shouldDismissByScrollDistance', () => {
    it('returns false below 500px and true at or above 500px in both directions', () => {
      expect(shouldDismissByScrollDistance(1000, 1000 + SCROLL_RETURN_DISMISS_SCROLL_PX - 1)).toBe(false);
      expect(shouldDismissByScrollDistance(1000, 1000 + SCROLL_RETURN_DISMISS_SCROLL_PX)).toBe(true);
      expect(shouldDismissByScrollDistance(1500, 1000)).toBe(true);
      expect(shouldDismissByScrollDistance(500, 1000)).toBe(true);
    });
  });

  describe('recordScrollJump and subscribeScrollReturn', () => {
    it('ignores small jumps without notifying listeners', () => {
      const listener = vi.fn();
      subscribeScrollReturn(listener);

      const res = recordScrollJump({ originY: 200, targetY: 260, docId: 'doc-1' });
      expect(res).toBeNull();
      expect(getScrollReturnSnapshot()).toBeNull();
      expect(listener).not.toHaveBeenCalled();
    });

    it('creates immutable state, increments jumpId, and notifies subscribers', () => {
      const listener = vi.fn();
      const unsubscribe = subscribeScrollReturn(listener);

      const first = recordScrollJump({ originY: 100, targetY: 850, docId: 'doc-1' });
      expect(first).toEqual({
        jumpId: 1,
        originY: 100,
        targetY: 850,
        direction: 'up',
        docId: 'doc-1',
      });
      expect(Object.isFrozen(first)).toBe(true);
      expect(getScrollReturnSnapshot()).toBe(first);
      expect(listener).toHaveBeenCalledTimes(1);

      const second = recordScrollJump({ originY: 1200, targetY: 300 });
      expect(second).toEqual({
        jumpId: 2,
        originY: 1200,
        targetY: 300,
        direction: 'down',
        docId: null,
      });
      expect(listener).toHaveBeenCalledTimes(2);

      unsubscribe();
      dismissScrollReturn();
      expect(listener).toHaveBeenCalledTimes(2);
    });
  });

  describe('dismissScrollReturn', () => {
    it('clears state and is a no-op when already null', () => {
      const listener = vi.fn();
      subscribeScrollReturn(listener);

      dismissScrollReturn();
      expect(listener).not.toHaveBeenCalled();

      recordScrollJump({ originY: 0, targetY: 600 });
      expect(listener).toHaveBeenCalledTimes(1);

      dismissScrollReturn();
      expect(getScrollReturnSnapshot()).toBeNull();
      expect(listener).toHaveBeenCalledTimes(2);

      dismissScrollReturn();
      expect(listener).toHaveBeenCalledTimes(2);
    });
  });

  describe('triggerScrollReturn', () => {
    it('returns false when no active jump is recorded', () => {
      expect(triggerScrollReturn()).toBe(false);
      expect(notifyJumpMock).not.toHaveBeenCalled();
    });

    it('scrolls smoothly back to originY, notifies reading pace, and clears state', () => {
      const scrollToMock = vi.fn();
      vi.stubGlobal('window', { scrollTo: scrollToMock });

      recordScrollJump({ originY: 420, targetY: 1600, docId: 'doc-abc' });
      const didTrigger = triggerScrollReturn();

      expect(didTrigger).toBe(true);
      expect(getScrollReturnSnapshot()).toBeNull();
      expect(notifyJumpMock).toHaveBeenCalledTimes(1);
      expect(scrollToMock).toHaveBeenCalledWith({
        top: 420,
        left: 0,
        behavior: 'smooth',
      });
    });
  });
});
