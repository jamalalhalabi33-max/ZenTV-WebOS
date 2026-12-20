export type DpadDirection = 'up' | 'down' | 'left' | 'right';

export const WEBOS_KEYCODES = {
  LEFT: 37,
  UP: 38,
  RIGHT: 39,
  DOWN: 40,
  ENTER: 13,
  BACK: 461,
  ESCAPE: 27,
  BACKSPACE: 8,
  CH_UP: 427,
  CH_DOWN: 428,
  PLAY: 415,
  PAUSE: 19,
  STOP: 413,
  REWIND: 412,
  FAST_FORWARD: 417,
};

let currentFocusedEl: HTMLElement | null = null;
let pendingObserver: MutationObserver | null = null;
let pendingTimer: number | null = null;

// Per-scope focus key memory so returning via Back ALWAYS lands on the exact card you entered from
const focusMemory = new Map<string, string>();

export function rememberFocus(scopeKey: string, focusKey: string | null | undefined): void {
  if (!scopeKey || !focusKey) return;
  focusMemory.set(scopeKey, focusKey);
}

export function recallFocus(scopeKey: string): string | null {
  return focusMemory.get(scopeKey) || null;
}

export function getCurrentFocusKey(): string | null {
  if (!currentFocusedEl) return null;
  return currentFocusedEl.getAttribute('data-focus-key');
}

export function getCurrentFocusedEl(): HTMLElement | null {
  return currentFocusedEl && currentFocusedEl.isConnected ? currentFocusedEl : null;
}

function isVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  if ((el as HTMLButtonElement).disabled) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isSidebarInput(el: HTMLElement): boolean {
  return el.getAttribute('data-sidebar-search') === 'true';
}

function getActiveScopeRoot(): ParentNode {
  const modals = Array.from(document.querySelectorAll<HTMLElement>('[data-focus-scope="modal"]')).filter(
    isVisible
  );
  if (modals.length > 0) {
    return modals[modals.length - 1];
  }
  return document;
}

export function getFocusableElements(scope?: ParentNode): HTMLElement[] {
  const root = scope || getActiveScopeRoot();
  return Array.from(root.querySelectorAll<HTMLElement>('[data-focusable="true"]')).filter(isVisible);
}

export function cancelPendingFocus(): void {
  if (pendingObserver) {
    pendingObserver.disconnect();
    pendingObserver = null;
  }
  if (pendingTimer !== null) {
    window.clearTimeout(pendingTimer);
    pendingTimer = null;
  }
}

export function setSpatialFocus(el: HTMLElement | null, scroll = true): void {
  if (currentFocusedEl && currentFocusedEl !== el) {
    currentFocusedEl.removeAttribute('data-focused');
  }
  currentFocusedEl = el;
  if (!el) return;

  el.setAttribute('data-focused', 'true');
  if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA' && el.tagName !== 'SELECT') {
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus();
    }
  }
  if (scroll) {
    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    } catch {
      el.scrollIntoView(false);
    }
  }
}

function findBestDefaultTarget(scope: ParentNode, preferredSelector?: string): HTMLElement | null {
  if (preferredSelector) {
    const preferred = scope.querySelector<HTMLElement>(preferredSelector);
    if (preferred && isVisible(preferred)) {
      return preferred;
    }
  }

  // Always check explicit default inside active scope first
  const explicitDefault = scope.querySelector<HTMLElement>('[data-focus-default="true"]');
  if (explicitDefault && isVisible(explicitDefault)) return explicitDefault;

  const isModal = scope !== document;
  if (isModal) {
    const modalItems = getFocusableElements(scope);
    return modalItems[0] || null;
  }

  // NEVER auto-focus the sidebar Search input! Always prefer main content area first.
  const main = document.querySelector('main');
  if (main) {
    const mainDefault = main.querySelector<HTMLElement>('[data-focus-default="true"]');
    if (mainDefault && isVisible(mainDefault)) return mainDefault;
    const mainItems = getFocusableElements(main).filter((el) => !isSidebarInput(el));
    if (mainItems.length > 0) return mainItems[0];
  }

  // Only fall back to non-input sidebar navigation buttons
  const navItems = getFocusableElements(document).filter(
    (el) => !isSidebarInput(el) && el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA'
  );
  return navItems[0] || null;
}

export function focusFirstInScope(preferredSelector?: string): boolean {
  const scope = getActiveScopeRoot();
  const target = findBestDefaultTarget(scope, preferredSelector);
  if (target) {
    cancelPendingFocus();
    setSpatialFocus(target);
    return true;
  }
  return false;
}

/**
 * Waits patiently for an async view/list to render the target element (e.g., after entering
 * a portal, category, or pressing Back), preventing focus from EVER jumping to the sidebar
 * Search bar while data is loading!
 */
export function waitAndFocus(options: {
  focusKey?: string | null;
  selector?: string;
  timeoutMs?: number;
  allowFallback?: boolean;
}): void {
  cancelPendingFocus();
  const timeoutMs = options.timeoutMs ?? 2400;
  const allowFallback = options.allowFallback ?? true;

  const tryResolve = (): boolean => {
    const scope = getActiveScopeRoot();
    if (options.focusKey) {
      const safeKey = options.focusKey.replace(/"/g, '\\"');
      const exact = scope.querySelector<HTMLElement>(`[data-focus-key="${safeKey}"]`);
      if (exact && isVisible(exact)) {
        setSpatialFocus(exact);
        return true;
      }
    }
    if (options.selector) {
      const sel = scope.querySelector<HTMLElement>(options.selector);
      if (sel && isVisible(sel)) {
        setSpatialFocus(sel);
        return true;
      }
    }
    return false;
  };

  if (tryResolve()) return;

  pendingObserver = new MutationObserver(() => {
    if (tryResolve()) {
      cancelPendingFocus();
    }
  });

  pendingObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-focus-key', 'data-focus-default', 'disabled'],
  });

  pendingTimer = window.setTimeout(() => {
    const resolved = tryResolve();
    cancelPendingFocus();
    if (!resolved && allowFallback) {
      // Fall back cleanly inside main — NEVER jump to the sidebar search input!
      const scope = getActiveScopeRoot();
      const target = findBestDefaultTarget(scope);
      if (target) setSpatialFocus(target);
    }
  }, timeoutMs);
}

function centerOf(rect: DOMRect) {
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

export function moveSpatialFocus(direction: DpadDirection): boolean {
  cancelPendingFocus();
  const scope = getActiveScopeRoot();
  const candidates = getFocusableElements(scope);
  if (candidates.length === 0) return false;

  const active =
    (document.activeElement instanceof HTMLElement &&
      document.activeElement.getAttribute('data-focusable') === 'true' &&
      isVisible(document.activeElement) &&
      document.activeElement) ||
    (currentFocusedEl && isVisible(currentFocusedEl) && scope.contains(currentFocusedEl)
      ? currentFocusedEl
      : null);

  if (!active) {
    const fallback = findBestDefaultTarget(scope) || candidates[0];
    setSpatialFocus(fallback);
    return true;
  }

  const from = active.getBoundingClientRect();
  const fc = centerOf(from);

  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (const el of candidates) {
    if (el === active) continue;
    const to = el.getBoundingClientRect();
    const tc = centerOf(to);

    const dx = tc.x - fc.x;
    const dy = tc.y - fc.y;

    let isValid = false;
    let primary = 0;
    let secondary = 0;
    let hasOverlap = false;

    switch (direction) {
      case 'left':
        isValid = to.right <= from.left + 8 || dx < -6;
        primary = Math.max(0, from.left - to.right);
        secondary = Math.abs(dy);
        hasOverlap = to.bottom > from.top + 4 && to.top < from.bottom - 4;
        break;
      case 'right':
        isValid = to.left >= from.right - 8 || dx > 6;
        primary = Math.max(0, to.left - from.right);
        secondary = Math.abs(dy);
        hasOverlap = to.bottom > from.top + 4 && to.top < from.bottom - 4;
        break;
      case 'up':
        isValid = to.bottom <= from.top + 8 || dy < -6;
        primary = Math.max(0, from.top - to.bottom);
        secondary = Math.abs(dx);
        hasOverlap = to.right > from.left + 4 && to.left < from.right - 4;
        break;
      case 'down':
        isValid = to.top >= from.bottom - 8 || dy > 6;
        primary = Math.max(0, to.top - from.bottom);
        secondary = Math.abs(dx);
        hasOverlap = to.right > from.left + 4 && to.left < from.right - 4;
        break;
    }

    if (!isValid) continue;

    const distance =
      direction === 'left' || direction === 'right'
        ? primary * 1.1 + secondary * (hasOverlap ? 0.35 : 2.6) + Math.abs(dx) * 0.12
        : primary * 1.1 + secondary * (hasOverlap ? 0.35 : 2.6) + Math.abs(dy) * 0.12;

    if (distance < bestScore) {
      bestScore = distance;
      best = el;
    }
  }

  if (best) {
    setSpatialFocus(best);
    return true;
  }
  return false;
}

export function getDirectionFromEvent(e: KeyboardEvent): DpadDirection | null {
  switch (e.key) {
    case 'ArrowLeft':
      return 'left';
    case 'ArrowRight':
      return 'right';
    case 'ArrowUp':
      return 'up';
    case 'ArrowDown':
      return 'down';
  }
  switch (e.keyCode) {
    case WEBOS_KEYCODES.LEFT:
      return 'left';
    case WEBOS_KEYCODES.RIGHT:
      return 'right';
    case WEBOS_KEYCODES.UP:
      return 'up';
    case WEBOS_KEYCODES.DOWN:
      return 'down';
  }
  return null;
}

export function isBackEvent(e: KeyboardEvent): boolean {
  return (
    e.key === 'Escape' ||
    e.key === 'BrowserBack' ||
    e.key === 'GoBack' ||
    e.keyCode === WEBOS_KEYCODES.BACK ||
    e.keyCode === WEBOS_KEYCODES.ESCAPE
  );
}
