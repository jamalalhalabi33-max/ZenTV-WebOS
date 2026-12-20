import type { AppSettings, FavoriteCategory, StalkerFavorite, StalkerPortal } from '../types';

const KEYS = {
  portals: 'zentv_webos_portals_v1',
  favorites: 'zentv_webos_favorites_v1',
  favoriteCategories: 'zentv_webos_favorite_categories_v1',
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
    matchSourceMode: 'default',
    beinFavoriteCategoryId: '',
    beinFavoriteCategoryName: '',
  };
}

export function loadSettings(): AppSettings {
  const defaults = getDefaultSettings();
  try {
    const raw = localStorage.getItem(KEYS.settings);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      playerEngine:
        parsed.playerEngine === 'lg-hardware' || parsed.playerEngine === 'web'
          ? parsed.playerEngine
          : defaults.playerEngine,
      stalkerhekEnabled:
        typeof parsed.stalkerhekEnabled === 'boolean'
          ? parsed.stalkerhekEnabled
          : defaults.stalkerhekEnabled,
      hlsModeEnabled:
        typeof parsed.hlsModeEnabled === 'boolean'
          ? parsed.hlsModeEnabled
          : defaults.hlsModeEnabled,
      matchSourceMode:
        parsed.matchSourceMode === 'bein_ar' || parsed.matchSourceMode === 'default'
          ? parsed.matchSourceMode
          : defaults.matchSourceMode,
      beinFavoriteCategoryId:
        typeof parsed.beinFavoriteCategoryId === 'string'
          ? parsed.beinFavoriteCategoryId.trim()
          : '',
      beinFavoriteCategoryName:
        typeof parsed.beinFavoriteCategoryName === 'string'
          ? parsed.beinFavoriteCategoryName.trim()
          : '',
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

export function loadFavoriteCategories(): FavoriteCategory[] {
  try {
    const raw = localStorage.getItem(KEYS.favoriteCategories);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as FavoriteCategory[]) : [];
  } catch {
    return [];
  }
}

export function saveFavoriteCategories(categories: FavoriteCategory[]): void {
  try {
    localStorage.setItem(KEYS.favoriteCategories, JSON.stringify(categories));
  } catch {
    // Ignore storage errors
  }
}
