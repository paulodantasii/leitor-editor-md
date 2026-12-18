import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import {
  SCROLL_RETURN_TIMEOUT_MS,
  createScrollSettleTracker,
  dismissScrollReturn,
  getScrollReturnSnapshot,
  subscribeScrollReturn,
  triggerScrollReturn,
} from '../../services/scrollReturnService';

const HOVER_RESUME_MIN_MS = 500;
const MANUAL_SCROLL_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' ',
]);

const EMPTY_SNAPSHOT = (): null => null;

/**
 * Botão flutuante discreto para retornar à posição anterior após um salto
 * programático de navegação. Desaparece após 10s (pausado no hover) ou após
 * 500px de rolagem manual na nova posição — o que ocorrer primeiro.
 */
export const ScrollReturnButton: React.FC = () => {
  const state = useSyncExternalStore(
    subscribeScrollReturn,
    getScrollReturnSnapshot,
    EMPTY_SNAPSHOT
  );
  const docId = useAppStore((s) => s.document?.docId ?? null);

  const timeoutIdRef = useRef<number | null>(null);
  const timerStartedAtRef = useRef<number>(0);
  const remainingMsRef = useRef<number>(SCROLL_RETURN_TIMEOUT_MS);
  const isHoveredRef = useRef<boolean>(false);
  const isSettledRef = useRef<boolean>(false);

  const clearAutoDismissTimeout = () => {
    if (timeoutIdRef.current !== null) {
      window.clearTimeout(timeoutIdRef.current);
      timeoutIdRef.current = null;
    }
  };

  const startAutoDismissTimeout = (durationMs: number) => {
    clearAutoDismissTimeout();
    timerStartedAtRef.current = Date.now();
    timeoutIdRef.current = window.setTimeout(() => {
      timeoutIdRef.current = null;
      dismissScrollReturn();
    }, durationMs);
  };

  // Descarta imediatamente ao fechar ou trocar de documento/aba
  useEffect(() => {
    dismissScrollReturn();
  }, [docId]);

  // Monitoramento de estabilização do salto suave, rolagem manual de 500px e timer de 10s
  useEffect(() => {
    if (!state || !docId) {
      return;
    }

    remainingMsRef.current = SCROLL_RETURN_TIMEOUT_MS;
    isHoveredRef.current = false;
    isSettledRef.current = false;
    clearAutoDismissTimeout();

    const tracker = createScrollSettleTracker({
      targetY: state.targetY,
      getScrollY: () => window.scrollY,
      getMaxScrollY: () =>
        Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
      onSettled: () => {
        isSettledRef.current = true;
        if (!isHoveredRef.current) {
          startAutoDismissTimeout(remainingMsRef.current);
        }
      },
      onDismiss: () => {
        dismissScrollReturn();
      },
    });

    const handleManualKey = (e: KeyboardEvent) => {
      if (MANUAL_SCROLL_KEYS.has(e.key)) {
        tracker.handleManualInput();
      }
    };

    window.addEventListener('scroll', tracker.handleScroll, { passive: true });
    window.addEventListener('scrollend', tracker.handleScrollEnd, { passive: true });
    window.addEventListener('wheel', tracker.handleManualInput, { passive: true });
    window.addEventListener('touchmove', tracker.handleManualInput, { passive: true });
    window.addEventListener('keydown', handleManualKey, { passive: true });

    return () => {
      tracker.dispose();
      clearAutoDismissTimeout();
      window.removeEventListener('scroll', tracker.handleScroll);
      window.removeEventListener('scrollend', tracker.handleScrollEnd);
      window.removeEventListener('wheel', tracker.handleManualInput);
      window.removeEventListener('touchmove', tracker.handleManualInput);
      window.removeEventListener('keydown', handleManualKey);
    };
  }, [state?.jumpId, state?.targetY, docId]);

  if (!state || !docId) {
    return null;
  }

  const handleMouseEnter = () => {
    isHoveredRef.current = true;
    if (timeoutIdRef.current !== null) {
      window.clearTimeout(timeoutIdRef.current);
      timeoutIdRef.current = null;
      const elapsed = Date.now() - timerStartedAtRef.current;
      remainingMsRef.current = Math.max(0, remainingMsRef.current - elapsed);
    }
  };

  const handleMouseLeave = () => {
    if (!isHoveredRef.current) return;
    isHoveredRef.current = false;
    if (!isSettledRef.current) return;
    const nextDuration = Math.max(HOVER_RESUME_MIN_MS, remainingMsRef.current);
    startAutoDismissTimeout(nextDuration);
  };

  const isUp = state.direction === 'up';
  const label = isUp
    ? 'Voltar para a posição anterior (acima)'
    : 'Voltar para a posição anterior (abaixo)';

  return (
    <button
      type="button"
      data-scroll-return-btn="true"
      onClick={() => triggerScrollReturn()}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      aria-label={label}
      title={label}
      style={{ bottom: 'calc(var(--footer-height, 24px) + 14px)' }}
      className="fixed right-4 sm:right-6 z-30 w-9 h-9 rounded-lg flex items-center justify-center bg-white/90 hover:bg-slate-100 text-slate-400 hover:text-slate-600 dark:bg-slate-800/85 dark:hover:bg-slate-700/95 dark:text-slate-500 dark:hover:text-slate-300 backdrop-blur-md border border-slate-200/90 dark:border-slate-700/80 shadow-sm hover:shadow-md transition-all duration-200 cursor-pointer active:scale-95 print:hidden"
    >
      {isUp ? <ArrowUp className="w-4 h-4" /> : <ArrowDown className="w-4 h-4" />}
    </button>
  );
};
