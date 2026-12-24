import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveSafeScrollBehavior,
  scrollWindowSafely,
  setActiveDocumentVirtualized,
} from './scrollNavigationService';

describe('scrollNavigationService', () => {
  afterEach(() => {
    setActiveDocumentVirtualized(false);
    vi.unstubAllGlobals();
  });

  describe('resolveSafeScrollBehavior', () => {
    it('keeps smooth behavior for short jumps on desktop', () => {
      expect(
        resolveSafeScrollBehavior({
          currentY: 200,
          targetY: 1200,
          preferredBehavior: 'smooth',
          viewportHeight: 800,
          isTouchDevice: false,
        })
      ).toBe('smooth');
    });

    it('switches to instant behavior for long jumps on desktop', () => {
      expect(
        resolveSafeScrollBehavior({
          currentY: 0,
          targetY: 2000,
          preferredBehavior: 'smooth',
          viewportHeight: 800,
          isTouchDevice: false,
        })
      ).toBe('instant');
    });

    it('uses a stricter threshold on touch devices', () => {
      expect(
        resolveSafeScrollBehavior({
          currentY: 0,
          targetY: 1400,
          preferredBehavior: 'smooth',
          viewportHeight: 800,
          isTouchDevice: true,
        })
      ).toBe('instant');

      expect(
        resolveSafeScrollBehavior({
          currentY: 0,
          targetY: 1200,
          preferredBehavior: 'smooth',
          viewportHeight: 800,
          isTouchDevice: true,
        })
      ).toBe('smooth');
    });

    it('always preserves explicit instant behavior', () => {
      expect(
        resolveSafeScrollBehavior({
          currentY: 0,
          targetY: 100,
          preferredBehavior: 'instant',
          viewportHeight: 800,
          isTouchDevice: false,
        })
      ).toBe('instant');
    });
  });

  describe('scrollWindowSafely', () => {
    it('calls window.scrollTo with smooth for short jumps', () => {
      const scrollToMock = vi.fn();
      vi.stubGlobal('window', {
        scrollY: 100,
        innerHeight: 800,
        scrollTo: scrollToMock,
        matchMedia: vi.fn().mockReturnValue({ matches: false }),
      });

      const behavior = scrollWindowSafely(700, 'smooth');
      expect(behavior).toBe('smooth');
      expect(scrollToMock).toHaveBeenCalledWith({
        top: 700,
        left: 0,
        behavior: 'smooth',
      });
    });

    it('calls window.scrollTo with instant for long jumps on touch devices', () => {
      const scrollToMock = vi.fn();
      vi.stubGlobal('window', {
        scrollY: 0,
        innerHeight: 744,
        scrollTo: scrollToMock,
        matchMedia: vi.fn().mockReturnValue({ matches: true }),
      });

      const behavior = scrollWindowSafely(45000, 'smooth');
      expect(behavior).toBe('instant');
      expect(scrollToMock).toHaveBeenCalledWith({
        top: 45000,
        left: 0,
        behavior: 'instant',
      });
    });

    it('preserves smooth behavior for ultra-long jumps when document is virtualized', () => {
      setActiveDocumentVirtualized(true);
      const scrollToMock = vi.fn();
      vi.stubGlobal('window', {
        scrollY: 0,
        innerHeight: 744,
        scrollTo: scrollToMock,
        matchMedia: vi.fn().mockReturnValue({ matches: true }),
      });

      const behavior = scrollWindowSafely(100000, 'smooth');
      expect(behavior).toBe('smooth');
      expect(scrollToMock).toHaveBeenCalledWith({
        top: 100000,
        left: 0,
        behavior: 'smooth',
      });
    });
  });
});
