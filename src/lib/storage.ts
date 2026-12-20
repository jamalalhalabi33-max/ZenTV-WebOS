import type { AppSettings, StalkerFavorite, StalkerPortal } from '../types';

const KEYS = {
  portals: 'zentv_webos_portals_v1',
  favorites: 'zentv_webos_favorites_v1',
  settings: 'zentv_webos_settings_v1',
};

export function isWebOsRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as Record<string, unknown>;
  return Boolean(
    w.webOS ||
      w.webOSSystem ||
      w.PalmSystem ||
      (window.location.protocol === 'file:' && /web0s|webos|smarttv/i.test(navigator.userAgent))
  );
}

export function getDefaultSettings(): AppSettings {
  return {
    playerEngine: isWebOsRuntime() ? 'lg-hardware' : 'web',
    stalkerhekEnabled: true,
    hlsModeEnabled: true,
    defaultStbModel: 'MAG420',
    startScreen: 'home',
    proxyBaseUrl: isWebOsRuntime() ? 'http://127.0.0.1:17788' : '',
  };
}

export function loadSettings(): AppSettings {
  const defaults = getDefaultSettings();
  try {
    const raw = localStorage.getItem(KEYS.settings);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...defaults,
      ...parsed,
    };
  } catch {
    return defaults;
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(KEYS.settings, JSON.stringify(settings));
  } catch {
    // Ignore storage quota issues on older TV browsers
  }
}

export function loadPortals(): StalkerPortal[] {
  try {
    const raw = localStorage.getItem(KEYS.portals);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StalkerPortal[]) : [];
  } catch {
    return [];
  }
}

export function savePortals(portals: StalkerPortal[]): void {
  try {
    localStorage.setItem(KEYS.portals, JSON.stringify(portals));
  } catch {
    // Ignore storage errors
  }
}

export function loadFavorites(): StalkerFavorite[] {
  try {
    const raw = localStorage.getItem(KEYS.favorites);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StalkerFavorite[]) : [];
  } catch {
    return [];
  }
}

export function saveFavorites(favorites: StalkerFavorite[]): void {
  try {
    localStorage.setItem(KEYS.favorites, JSON.stringify(favorites));
  } catch {
    // Ignore storage errors
  }
}
