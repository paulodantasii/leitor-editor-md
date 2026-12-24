import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SCROLL_RETURN_DISMISS_SCROLL_PX,
  SCROLL_RETURN_MIN_JUMP_PX,
  SCROLL_SETTLE_IDLE_MS,
  SCROLL_SETTLE_INITIAL_FALLBACK_MS,
  computeScrollReturnDirection,
  createScrollSettleTracker,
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

    it('scrolls instantly back to originY on very long jumps to protect WebKit memory', () => {
      const scrollToMock = vi.fn();
      vi.stubGlobal('window', {
        scrollY: 40000,
        innerHeight: 744,
        scrollTo: scrollToMock,
      });

      recordScrollJump({ originY: 420, targetY: 40000, docId: 'doc-cf' });
      const didTrigger = triggerScrollReturn();

      expect(didTrigger).toBe(true);
      expect(scrollToMock).toHaveBeenCalledWith({
        top: 420,
        left: 0,
        behavior: 'instant',
      });
    });
  });

  describe('createScrollSettleTracker', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('keeps tracking during a long smooth scroll (> 2.5s) and only dismisses after 500px manual scroll post-settle', () => {
      let currentY = 0;
      const onSettled = vi.fn();
      const onDismiss = vi.fn();

      const tracker = createScrollSettleTracker({
        targetY: 12000,
        getScrollY: () => currentY,
        getMaxScrollY: () => 20000,
        onSettled,
        onDismiss,
      });

      // Simulate 50 steps of 50ms each (2.5s total) from 0 to 11800px
      for (let step = 1; step <= 50; step++) {
        vi.advanceTimersByTime(50);
        currentY = step * 236; // 50 * 236 = 11800
        tracker.handleScroll();
        expect(tracker.isSettled()).toBe(false);
        expect(onSettled).not.toHaveBeenCalled();
        expect(onDismiss).not.toHaveBeenCalled();
      }

      // Reach target within tolerance
      vi.advanceTimersByTime(50);
      currentY = 11990;
      tracker.handleScroll();

      expect(tracker.isSettled()).toBe(true);
      expect(onSettled).toHaveBeenCalledTimes(1);
      expect(onSettled).toHaveBeenCalledWith(11990);
      expect(onDismiss).not.toHaveBeenCalled();

      // Small manual scroll (< 500px) should not dismiss
      currentY = 12400;
      tracker.handleScroll();
      expect(onDismiss).not.toHaveBeenCalled();

      // Manual scroll >= 500px should dismiss
      currentY = 12500;
      tracker.handleScroll();
      expect(onDismiss).toHaveBeenCalledTimes(1);

      tracker.dispose();
    });

    it('settles when clamped at maxScrollY even if targetY is beyond document bottom', () => {
      let currentY = 0;
      const onSettled = vi.fn();
      const onDismiss = vi.fn();

      const tracker = createScrollSettleTracker({
        targetY: 10000,
        getScrollY: () => currentY,
        getMaxScrollY: () => 8500,
        onSettled,
        onDismiss,
      });

      currentY = 8490;
      tracker.handleScroll();

      expect(tracker.isSettled()).toBe(true);
      expect(onSettled).toHaveBeenCalledWith(8490);
      expect(onDismiss).not.toHaveBeenCalled();

      tracker.dispose();
    });

    it('ignores premature scrollend if scroll events continue, and settles after idleMs if stopped', () => {
      let currentY = 1000;
      const onSettled = vi.fn();
      const onDismiss = vi.fn();

      const tracker = createScrollSettleTracker({
        targetY: 8000,
        getScrollY: () => currentY,
        getMaxScrollY: () => 15000,
        onSettled,
        onDismiss,
      });

      // Stale scrollend while still far from targetY
      tracker.handleScrollEnd();
      expect(tracker.isSettled()).toBe(false);
      expect(onSettled).not.toHaveBeenCalled();

      // Another scroll event arrives before idleMs -> postpones settle
      vi.advanceTimersByTime(SCROLL_SETTLE_IDLE_MS - 50);
      currentY = 2500;
      tracker.handleScroll();
      expect(tracker.isSettled()).toBe(false);

      // No more scroll events -> settles after idleMs
      vi.advanceTimersByTime(SCROLL_SETTLE_IDLE_MS);
      expect(tracker.isSettled()).toBe(true);
      expect(onSettled).toHaveBeenCalledWith(2500);
      expect(onDismiss).not.toHaveBeenCalled();

      tracker.dispose();
    });

    it('settles via initialFallbackMs when no scroll events occur', () => {
      const onSettled = vi.fn();
      const onDismiss = vi.fn();

      const tracker = createScrollSettleTracker({
        targetY: 5000,
        getScrollY: () => 300,
        getMaxScrollY: () => 10000,
        onSettled,
        onDismiss,
      });

      vi.advanceTimersByTime(SCROLL_SETTLE_INITIAL_FALLBACK_MS - 1);
      expect(tracker.isSettled()).toBe(false);

      vi.advanceTimersByTime(1);
      expect(tracker.isSettled()).toBe(true);
      expect(onSettled).toHaveBeenCalledWith(300);
      expect(onDismiss).not.toHaveBeenCalled();

      tracker.dispose();
    });

    it('settles immediately on manual input mid-scroll and dismisses after 500px from there', () => {
      let currentY = 2000;
      const onSettled = vi.fn();
      const onDismiss = vi.fn();

      const tracker = createScrollSettleTracker({
        targetY: 12000,
        getScrollY: () => currentY,
        getMaxScrollY: () => 20000,
        onSettled,
        onDismiss,
      });

      tracker.handleManualInput();
      expect(tracker.isSettled()).toBe(true);
      expect(onSettled).toHaveBeenCalledWith(2000);
      expect(onDismiss).not.toHaveBeenCalled();

      currentY = 2499;
      tracker.handleScroll();
      expect(onDismiss).not.toHaveBeenCalled();

      currentY = 2500;
      tracker.handleScroll();
      expect(onDismiss).toHaveBeenCalledTimes(1);

      tracker.dispose();
    });

    it('cancels pending timers cleanly on dispose', () => {
      const onSettled = vi.fn();
      const onDismiss = vi.fn();

      const tracker = createScrollSettleTracker({
        targetY: 5000,
        getScrollY: () => 0,
        getMaxScrollY: () => 10000,
        onSettled,
        onDismiss,
      });

      tracker.dispose();
      vi.advanceTimersByTime(SCROLL_SETTLE_INITIAL_FALLBACK_MS + 500);
      expect(tracker.isSettled()).toBe(false);
      expect(onSettled).not.toHaveBeenCalled();
      expect(onDismiss).not.toHaveBeenCalled();
    });
  });
});
