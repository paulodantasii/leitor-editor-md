import { notifyReadingPaceProgrammaticJump } from './readingPaceService';
import { scrollWindowSafely } from './scrollNavigationService';

export const SCROLL_RETURN_MIN_JUMP_PX = 120;
export const SCROLL_RETURN_TIMEOUT_MS = 10_000;
export const SCROLL_RETURN_DISMISS_SCROLL_PX = 500;
export const SCROLL_SETTLE_TOLERANCE_PX = 24;
export const SCROLL_SETTLE_IDLE_MS = 200;
export const SCROLL_SETTLE_INITIAL_FALLBACK_MS = 400;

export type ScrollReturnDirection = 'up' | 'down';

export interface ScrollReturnState {
  readonly jumpId: number;
  readonly originY: number;
  readonly targetY: number;
  readonly direction: ScrollReturnDirection;
  readonly docId: string | null;
}

export interface RecordScrollJumpInput {
  originY: number;
  targetY: number;
  docId?: string | null;
}

type ScrollReturnListener = () => void;
type ProgrammaticReturnScrollHandler = (originY: number) => boolean;

const listeners = new Set<ScrollReturnListener>();
let currentState: ScrollReturnState | null = null;
let nextJumpId = 1;
let scrollReturnExecutor: ProgrammaticReturnScrollHandler | null = null;

function notifyListeners(): void {
  listeners.forEach((listener) => {
    listener();
  });
}

/**
 * Normaliza uma coordenada vertical de scroll para inteiro não negativo.
 */
export function normalizeScrollCoord(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.round(value);
}

/**
 * Calcula a direção da seta para retornar à posição de origem:
 * se o salto desceu (`originY < targetY`), a origem está acima (`'up'`).
 */
export function computeScrollReturnDirection(
  originY: number,
  targetY: number
): ScrollReturnDirection {
  return originY < targetY ? 'up' : 'down';
}

/**
 * Retorna `true` quando o deslocamento programático é grande o suficiente
 * para justificar exibir o botão de retorno.
 */
export function shouldOfferScrollReturn(
  originY: number,
  targetY: number,
  minJumpPx = SCROLL_RETURN_MIN_JUMP_PX
): boolean {
  const normalizedOrigin = normalizeScrollCoord(originY);
  const normalizedTarget = normalizeScrollCoord(targetY);
  return Math.abs(normalizedTarget - normalizedOrigin) >= minJumpPx;
}

/**
 * Retorna `true` quando o usuário já rolou manualmente uma distância >= `maxScrollPx`
 * a partir da posição de destino estabilizada.
 */
export function shouldDismissByScrollDistance(
  currentY: number,
  anchorY: number,
  maxScrollPx = SCROLL_RETURN_DISMISS_SCROLL_PX
): boolean {
  const normalizedCurrent = normalizeScrollCoord(currentY);
  const normalizedAnchor = normalizeScrollCoord(anchorY);
  return Math.abs(normalizedCurrent - normalizedAnchor) >= maxScrollPx;
}

/**
 * Snapshot atual do estado do botão de retorno (compatível com `useSyncExternalStore`).
 */
export function getScrollReturnSnapshot(): ScrollReturnState | null {
  return currentState;
}

/**
 * Inscreve um listener para mudanças no estado de retorno de scroll.
 */
export function subscribeScrollReturn(listener: ScrollReturnListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Registra um salto programático de scroll e publica o estado caso o deslocamento
 * atinja o limiar mínimo.
 */
export function recordScrollJump(input: RecordScrollJumpInput): ScrollReturnState | null {
  const originY = normalizeScrollCoord(input.originY);
  const targetY = normalizeScrollCoord(input.targetY);

  if (!shouldOfferScrollReturn(originY, targetY)) {
    return null;
  }

  const state: ScrollReturnState = Object.freeze({
    jumpId: nextJumpId++,
    originY,
    targetY,
    direction: computeScrollReturnDirection(originY, targetY),
    docId: input.docId ?? null,
  });

  currentState = state;
  notifyListeners();
  return state;
}

/**
 * Oculta imediatamente o botão de retorno de scroll.
 */
export function dismissScrollReturn(): void {
  if (currentState === null) {
    return;
  }
  currentState = null;
  notifyListeners();
}

export function registerScrollReturnExecutor(
  handler: ProgrammaticReturnScrollHandler
): () => void {
  scrollReturnExecutor = handler;
  return () => {
    if (scrollReturnExecutor === handler) {
      scrollReturnExecutor = null;
    }
  };
}

/**
 * Executa o retorno suave à posição anterior registrada e limpa o estado.
 */
export function triggerScrollReturn(): boolean {
  const state = currentState;
  if (!state) {
    return false;
  }

  const { originY } = state;
  dismissScrollReturn();
  notifyReadingPaceProgrammaticJump();

  if (scrollReturnExecutor && scrollReturnExecutor(originY)) {
    return true;
  }

  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    scrollWindowSafely(originY, 'smooth');
  }

  return true;
}

export interface ScrollSettleTrackerOptions {
  readonly targetY: number;
  readonly getScrollY: () => number;
  readonly getMaxScrollY: () => number;
  readonly onSettled: (anchorY: number) => void;
  readonly onDismiss: () => void;
  readonly tolerancePx?: number;
  readonly idleMs?: number;
  readonly initialFallbackMs?: number;
  readonly dismissScrollPx?: number;
}

export interface ScrollSettleTracker {
  handleScroll: () => void;
  handleScrollEnd: () => void;
  handleManualInput: () => void;
  isSettled: () => boolean;
  dispose: () => void;
}

/**
 * Rastreia a estabilização de um salto suave de scroll (independente da duração
 * total da animação) antes de iniciar o monitoramento de rolagem manual.
 */
export function createScrollSettleTracker(
  options: ScrollSettleTrackerOptions
): ScrollSettleTracker {
  const tolerancePx = options.tolerancePx ?? SCROLL_SETTLE_TOLERANCE_PX;
  const idleMs = options.idleMs ?? SCROLL_SETTLE_IDLE_MS;
  const initialFallbackMs =
    options.initialFallbackMs ?? SCROLL_SETTLE_INITIAL_FALLBACK_MS;
  const dismissScrollPx =
    options.dismissScrollPx ?? SCROLL_RETURN_DISMISS_SCROLL_PX;

  let settled = false;
  let disposed = false;
  let anchorY: number | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;

  const clearSettleTimer = () => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  const getEffectiveTargetY = (): number => {
    const normalizedTarget = normalizeScrollCoord(options.targetY);
    const normalizedMax = normalizeScrollCoord(options.getMaxScrollY());
    return Math.min(normalizedTarget, normalizedMax);
  };

  const settle = (y: number) => {
    if (disposed || settled) return;
    settled = true;
    anchorY = y;
    clearSettleTimer();
    options.onSettled(y);
  };

  const scheduleSettle = (delayMs: number) => {
    if (disposed || settled) return;
    clearSettleTimer();
    settleTimer = setTimeout(() => {
      settleTimer = null;
      settle(normalizeScrollCoord(options.getScrollY()));
    }, delayMs);
  };

  scheduleSettle(initialFallbackMs);

  return {
    handleScroll: () => {
      if (disposed) return;

      const currentY = normalizeScrollCoord(options.getScrollY());
      if (!settled) {
        const effectiveTargetY = getEffectiveTargetY();
        if (Math.abs(currentY - effectiveTargetY) <= tolerancePx) {
          settle(currentY);
          return;
        }
        scheduleSettle(idleMs);
        return;
      }

      if (
        anchorY !== null &&
        shouldDismissByScrollDistance(currentY, anchorY, dismissScrollPx)
      ) {
        options.onDismiss();
      }
    },

    handleScrollEnd: () => {
      if (disposed || settled) return;

      const currentY = normalizeScrollCoord(options.getScrollY());
      const effectiveTargetY = getEffectiveTargetY();
      if (Math.abs(currentY - effectiveTargetY) <= tolerancePx) {
        settle(currentY);
        return;
      }

      scheduleSettle(idleMs);
    },

    handleManualInput: () => {
      if (disposed || settled) return;
      settle(normalizeScrollCoord(options.getScrollY()));
    },

    isSettled: () => settled,

    dispose: () => {
      disposed = true;
      clearSettleTimer();
    },
  };
}

/**
 * Reseta o estado interno do serviço (uso exclusivo em testes unitários).
 */
export function resetScrollReturnServiceForTests(): void {
  currentState = null;
  nextJumpId = 1;
  scrollReturnExecutor = null;
  listeners.clear();
}
