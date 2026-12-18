import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import {
  SCROLL_RETURN_TIMEOUT_MS,
  dismissScrollReturn,
  getScrollReturnSnapshot,
  shouldDismissByScrollDistance,
  subscribeScrollReturn,
  triggerScrollReturn,
} from '../../services/scrollReturnService';

const SCROLL_SETTLE_TOLERANCE_PX = 24;
const SCROLL_SETTLE_FALLBACK_MS = 750;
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

  // Descarta imediatamente ao fechar ou trocar de documento/aba
  useEffect(() => {
    dismissScrollReturn();
  }, [docId]);

  // Temporizador de 10s com pausa durante hover
  useEffect(() => {
    if (!state || !docId) {
      return;
    }

    remainingMsRef.current = SCROLL_RETURN_TIMEOUT_MS;
    isHoveredRef.current = false;

    const startTimeout = (durationMs: number) => {
      if (timeoutIdRef.current !== null) {
        window.clearTimeout(timeoutIdRef.current);
      }
      timerStartedAtRef.current = Date.now();
      timeoutIdRef.current = window.setTimeout(() => {
        timeoutIdRef.current = null;
        dismissScrollReturn();
      }, durationMs);
    };

    startTimeout(SCROLL_RETURN_TIMEOUT_MS);

    return () => {
      if (timeoutIdRef.current !== null) {
        window.clearTimeout(timeoutIdRef.current);
        timeoutIdRef.current = null;
      }
    };
  }, [state?.jumpId, docId]);

  // Monitoramento da rolagem manual de 500px após estabilização do salto suave
  useEffect(() => {
    if (!state || !docId) {
      return;
    }

    let settled = false;
    let anchorY: number | null = null;
    let settleFallbackTimer: number | null = null;

    const markSettled = () => {
      if (settled) return;
      settled = true;
      anchorY = window.scrollY;
      if (settleFallbackTimer !== null) {
        window.clearTimeout(settleFallbackTimer);
        settleFallbackTimer = null;
      }
    };

    const handleScroll = () => {
      if (!settled) {
        if (Math.abs(window.scrollY - state.targetY) <= SCROLL_SETTLE_TOLERANCE_PX) {
          markSettled();
        }
        return;
      }

      if (anchorY !== null && shouldDismissByScrollDistance(window.scrollY, anchorY)) {
        dismissScrollReturn();
      }
    };

    const handleScrollEnd = () => {
      markSettled();
    };

    const handleManualInput = () => {
      markSettled();
    };

    const handleManualKey = (e: KeyboardEvent) => {
      if (MANUAL_SCROLL_KEYS.has(e.key)) {
        markSettled();
      }
    };

    settleFallbackTimer = window.setTimeout(markSettled, SCROLL_SETTLE_FALLBACK_MS);

    window.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('scrollend', handleScrollEnd, { passive: true });
    window.addEventListener('wheel', handleManualInput, { passive: true });
    window.addEventListener('touchmove', handleManualInput, { passive: true });
    window.addEventListener('keydown', handleManualKey, { passive: true });

    return () => {
      if (settleFallbackTimer !== null) {
        window.clearTimeout(settleFallbackTimer);
      }
      window.removeEventListener('scroll', handleScroll);
      window.removeEventListener('scrollend', handleScrollEnd);
      window.removeEventListener('wheel', handleManualInput);
      window.removeEventListener('touchmove', handleManualInput);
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
    const nextDuration = Math.max(HOVER_RESUME_MIN_MS, remainingMsRef.current);
    timerStartedAtRef.current = Date.now();
    timeoutIdRef.current = window.setTimeout(() => {
      timeoutIdRef.current = null;
      dismissScrollReturn();
    }, nextDuration);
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
      className="fixed right-4 sm:right-6 z-30 w-9 h-9 sm:w-10 sm:h-10 rounded-full flex items-center justify-center bg-slate-900/50 dark:bg-slate-800/60 hover:bg-slate-900/85 dark:hover:bg-slate-700/90 text-white/90 hover:text-white backdrop-blur-md border border-white/15 dark:border-slate-600/40 shadow-md transition-all duration-200 cursor-pointer active:scale-95 print:hidden"
    >
      {isUp ? <ArrowUp className="w-4 h-4" /> : <ArrowDown className="w-4 h-4" />}
    </button>
  );
};
