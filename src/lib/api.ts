import type {
  AppSettings,
  MatchStreamResult,
  ResolvedStreamInfo,
  SportMatch,
  StalkerCategory,
  StalkerMediaType,
  StalkerPageResult,
  StalkerPortal,
} from '../types';
import { isWebOsRuntime } from './storage';

const WEBOS_SERVICE_URI = 'luna://com.zentv.webos.service';
let webOsServiceStarted = false;

export function getApiBase(): string {
  if (isWebOsRuntime()) return 'http://127.0.0.1:17788';
  return '';
}

export function ensureWebOsProxyService(): Promise<boolean> {
  if (!isWebOsRuntime() || webOsServiceStarted) return Promise.resolve(webOsServiceStarted);
  const w = window as unknown as {
    webOS?: {
      service?: {
        request: (
          uri: string,
          opts: {
            method: string;
            parameters?: Record<string, unknown>;
            onSuccess?: (res: unknown) => void;
            onFailure?: (err: unknown) => void;
          }
        ) => void;
      };
    };
  };
  if (!w.webOS?.service?.request) return Promise.resolve(false);

  return new Promise((resolve) => {
    try {
      w.webOS!.service!.request(WEBOS_SERVICE_URI, {
        method: 'start',
        parameters: { subscribe: false },
        onSuccess: () => {
          webOsServiceStarted = true;
          resolve(true);
        },
        onFailure: () => {
          resolve(false);
        },
      });
    } catch {
      resolve(false);
    }
  });
}

async function apiPost<T>(path: string, body: Record<string, unknown>): Promise<T> {
  if (isWebOsRuntime()) {
    await ensureWebOsProxyService();
  }
  const base = getApiBase();
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(data.error || `Request failed (${res.status})`));
  }
  return data as T;
}

async function apiGet<T>(path: string): Promise<T> {
  if (isWebOsRuntime()) {
    await ensureWebOsProxyService();
  }
  const base = getApiBase();
  const res = await fetch(`${base}${path}`, { method: 'GET', cache: 'no-store' });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(data.error || `Request failed (${res.status})`));
  }
  return data as T;
}

export async function connectPortal(
  portal: StalkerPortal
): Promise<{ portal: StalkerPortal; endpointUrl: string; token: string; watchdogTimeoutSec: number }> {
  return apiPost('/api/stalker/connect', { portal });
}

export async function fetchCategories(
  portal: StalkerPortal,
  mediaType: StalkerMediaType
): Promise<{ categories: StalkerCategory[]; portal: StalkerPortal }> {
  return apiPost('/api/stalker/categories', { portal, mediaType });
}

export async function fetchOrderedList(params: {
  portal: StalkerPortal;
  mediaType: StalkerMediaType;
  categoryId?: string;
  page?: number;
  search?: string;
  movieId?: string;
  seasonId?: string;
}): Promise<{ result: StalkerPageResult; portal: StalkerPortal }> {
  return apiPost('/api/stalker/list', params);
}

export async function resolveStream(
  params: {
    portal: StalkerPortal;
    mediaType: StalkerMediaType;
    cmd: string;
    seriesNumber?: number;
    streamId?: string;
  },
  settings: Pick<AppSettings, 'hlsModeEnabled' | 'stalkerhekEnabled'>
): Promise<ResolvedStreamInfo> {
  const info = await apiPost<ResolvedStreamInfo>('/api/stalker/resolve', {
    ...params,
    hlsMode: settings.hlsModeEnabled,
    stalkerhekEnabled: settings.stalkerhekEnabled,
  });

  const base = getApiBase();
  if (info.playUrl.startsWith('/') && base) {
    return {
      ...info,
      playUrl: `${base}${info.playUrl}`,
    };
  }
  return info;
}

export async function destroyProxySession(sessionId: string | undefined): Promise<void> {
  if (!sessionId) return;
  try {
    const base = getApiBase();
    await fetch(`${base}/api/stalkerhek/session/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  } catch {
    // Non-fatal cleanup
  }
}

export function getProxiedImageUrl(
  rawUrl: string | null | undefined,
  portal?: StalkerPortal
): string | null {
  if (!rawUrl) return null;
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('./') || rawUrl.startsWith('/brand/')) {
    return rawUrl;
  }
  const base = getApiBase();
  const mac = encodeURIComponent(portal?.macAddress || '00:1A:79:00:00:00');
  return `${base}/api/stalker/image?url=${encodeURIComponent(rawUrl)}&mac=${mac}`;
}

export async function fetchMatches(): Promise<{ matches: SportMatch[]; fetchedAt: number }> {
  return apiGet('/api/matches');
}

export async function resolveMatchStreams(params: {
  watchUrl: string;
  externalMatchId?: string;
  matchCardId?: string;
}): Promise<MatchStreamResult> {
  const result = await apiPost<MatchStreamResult>('/api/matches/resolve', params);
  const base = getApiBase();
  if (base && result.servers.length > 0) {
    return {
      ...result,
      servers: result.servers.map((srv) => ({
        ...srv,
        playUrl:
          srv.playUrl && srv.playUrl.startsWith('/') ? `${base}${srv.playUrl}` : srv.playUrl,
      })),
    };
  }
  return result;
}

export async function destroyMatchSession(sessionId: string | undefined): Promise<void> {
  if (!sessionId) return;
  try {
    const base = getApiBase();
    await fetch(`${base}/api/matches/session/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  } catch {
    // Non-fatal cleanup
  }
}

export function getMatchLogoUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('./') || rawUrl.startsWith('/brand/')) {
    return rawUrl;
  }
  const base = getApiBase();
  return `${base}/api/matches/image?url=${encodeURIComponent(rawUrl)}`;
}

export function getSanitizedMatchEmbedUrl(
  embedUrl: string | null | undefined,
  embedReferer?: string | null
): string | null {
  if (!embedUrl) return null;
  try {
    const parsed = new URL(embedUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  const base = getApiBase();
  const refParam = embedReferer ? `&ref=${encodeURIComponent(embedReferer)}` : '';
  return `${base}/api/matches/embed?url=${encodeURIComponent(embedUrl)}${refParam}`;
}
