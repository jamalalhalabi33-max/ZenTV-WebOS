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

export function setSpatialFocus(el: HTMLElement | null, scroll = true): void {
  if (currentFocusedEl && currentFocusedEl !== el) {
    currentFocusedEl.removeAttribute('data-focused');
  }
  currentFocusedEl = el;
  if (!el) return;

  el.setAttribute('data-focused', 'true');
  if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA' && el.tagName !== 'SELECT') {
    el.focus({ preventScroll: true });
  }
  if (scroll) {
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }
}

export function focusFirstInScope(preferredSelector?: string): boolean {
  const scope = getActiveScopeRoot();
  if (preferredSelector) {
    const preferred = scope.querySelector<HTMLElement>(preferredSelector);
    if (preferred && isVisible(preferred)) {
      setSpatialFocus(preferred);
      return true;
    }
  }
  const items = getFocusableElements(scope);
  if (items.length > 0) {
    setSpatialFocus(items[0]);
    return true;
  }
  return false;
}

function centerOf(rect: DOMRect) {
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

export function moveSpatialFocus(direction: DpadDirection): boolean {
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
    setSpatialFocus(candidates[0]);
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

    // Heavily favor elements aligned in the same row/column for crisp TV D-pad feel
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
