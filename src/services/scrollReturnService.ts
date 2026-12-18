import { notifyReadingPaceProgrammaticJump } from './readingPaceService';

export const SCROLL_RETURN_MIN_JUMP_PX = 120;
export const SCROLL_RETURN_TIMEOUT_MS = 10_000;
export const SCROLL_RETURN_DISMISS_SCROLL_PX = 500;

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

const listeners = new Set<ScrollReturnListener>();
let currentState: ScrollReturnState | null = null;
let nextJumpId = 1;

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

  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo({ top: originY, left: 0, behavior: 'smooth' });
  }

  return true;
}

/**
 * Reseta o estado interno do serviço (uso exclusivo em testes unitários).
 */
export function resetScrollReturnServiceForTests(): void {
  currentState = null;
  nextJumpId = 1;
  listeners.clear();
}
