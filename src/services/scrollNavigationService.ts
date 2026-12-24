export const SMOOTH_SCROLL_MAX_VIEWPORTS_DESKTOP = 2;
export const SMOOTH_SCROLL_MAX_PX_DESKTOP = 1600;
export const SMOOTH_SCROLL_MAX_VIEWPORTS_TOUCH = 1.5;
export const SMOOTH_SCROLL_MAX_PX_TOUCH = 1200;

export interface SafeScrollBehaviorOptions {
  readonly currentY: number;
  readonly targetY: number;
  readonly preferredBehavior?: ScrollBehavior;
  readonly viewportHeight?: number;
  readonly isTouchDevice?: boolean;
  readonly isVirtualized?: boolean;
}

let activeDocumentVirtualized = false;

export function setActiveDocumentVirtualized(enabled: boolean): void {
  activeDocumentVirtualized = Boolean(enabled);
}

export function isActiveDocumentVirtualized(): boolean {
  return activeDocumentVirtualized;
}

/**
 * Detecta dispositivos com ponteiro impreciso (touch, como iPad e celulares).
 */
export function isCoarsePointerDevice(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(pointer: coarse)').matches;
}

/**
 * Decide entre rolagem suave (`smooth`) e instantânea (`instant`) com base na
 * distância do salto. Em saltos longos, a animação suave força o WebKit (iPadOS)
 * a rasterizar centenas de telas intermediárias na memória gráfica (GPU tiles),
 * podendo encerrar o processo por falta de memória (Jetsam).
 */
export function resolveSafeScrollBehavior(
  options: SafeScrollBehaviorOptions
): ScrollBehavior {
  if (options.preferredBehavior === 'instant') {
    return 'instant';
  }

  // Quando o documento está virtualizado em seções, saltos longos deslizam apenas
  // sobre placeholders vazios (contain: strict), permitindo rolagem suave segura.
  if (options.isVirtualized) {
    return options.preferredBehavior ?? 'smooth';
  }

  const currentY = Number.isFinite(options.currentY) ? Math.round(options.currentY) : 0;
  const targetY = Number.isFinite(options.targetY) ? Math.round(options.targetY) : 0;
  const distance = Math.abs(targetY - currentY);

  const vh =
    typeof options.viewportHeight === 'number' &&
    Number.isFinite(options.viewportHeight) &&
    options.viewportHeight > 0
      ? options.viewportHeight
      : 800;

  const maxSmoothDistance = options.isTouchDevice
    ? Math.max(SMOOTH_SCROLL_MAX_PX_TOUCH, Math.round(vh * SMOOTH_SCROLL_MAX_VIEWPORTS_TOUCH))
    : Math.max(SMOOTH_SCROLL_MAX_PX_DESKTOP, Math.round(vh * SMOOTH_SCROLL_MAX_VIEWPORTS_DESKTOP));

  if (distance > maxSmoothDistance) {
    return 'instant';
  }

  return options.preferredBehavior ?? 'smooth';
}

/**
 * Executa `window.scrollTo` usando `smooth` apenas para saltos curtos e
 * `instant` automaticamente para saltos longos.
 */
export function scrollWindowSafely(
  targetY: number,
  preferredBehavior: ScrollBehavior = 'smooth'
): ScrollBehavior {
  if (typeof window === 'undefined' || typeof window.scrollTo !== 'function') {
    return 'instant';
  }

  const currentY = Number.isFinite(window.scrollY) ? window.scrollY : 0;
  const viewportHeight =
    Number.isFinite(window.innerHeight) && window.innerHeight > 0 ? window.innerHeight : 800;
  const safeTargetY = Number.isFinite(targetY) && targetY > 0 ? Math.round(targetY) : 0;

  const behavior = resolveSafeScrollBehavior({
    currentY,
    targetY: safeTargetY,
    preferredBehavior,
    viewportHeight,
    isTouchDevice: isCoarsePointerDevice(),
    isVirtualized: activeDocumentVirtualized,
  });

  window.scrollTo({
    top: safeTargetY,
    left: 0,
    behavior,
  });

  return behavior;
}
