import type {
  AppSettings,
  ResolvedStreamInfo,
  StalkerCategory,
  StalkerMediaType,
  StalkerPageResult,
  StalkerPortal,
} from '../types';
import { isWebOsRuntime } from './storage';

const WEBOS_SERVICE_URI = 'luna://com.zentv.webos.service';
let webOsServiceStarted = false;

export function getApiBase(settings?: Pick<AppSettings, 'proxyBaseUrl'>): string {
  const custom = settings?.proxyBaseUrl?.trim().replace(/\/+$/, '');
  if (custom) return custom;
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

async function apiPost<T>(
  path: string,
  body: Record<string, unknown>,
  settings: Pick<AppSettings, 'proxyBaseUrl'>
): Promise<T> {
  if (isWebOsRuntime()) {
    await ensureWebOsProxyService();
  }
  const base = getApiBase(settings);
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

export async function connectPortal(
  portal: StalkerPortal,
  settings: AppSettings
): Promise<{ portal: StalkerPortal; endpointUrl: string; token: string; watchdogTimeoutSec: number }> {
  return apiPost('/api/stalker/connect', { portal }, settings);
}

export async function fetchCategories(
  portal: StalkerPortal,
  mediaType: StalkerMediaType,
  settings: AppSettings
): Promise<{ categories: StalkerCategory[]; portal: StalkerPortal }> {
  return apiPost('/api/stalker/categories', { portal, mediaType }, settings);
}

export async function fetchOrderedList(
  params: {
    portal: StalkerPortal;
    mediaType: StalkerMediaType;
    categoryId?: string;
    page?: number;
    search?: string;
    movieId?: string;
    seasonId?: string;
  },
  settings: AppSettings
): Promise<{ result: StalkerPageResult; portal: StalkerPortal }> {
  return apiPost('/api/stalker/list', params, settings);
}

export async function resolveStream(
  params: {
    portal: StalkerPortal;
    mediaType: StalkerMediaType;
    cmd: string;
    seriesNumber?: number;
    streamId?: string;
  },
  settings: AppSettings
): Promise<ResolvedStreamInfo> {
  const info = await apiPost<ResolvedStreamInfo>(
    '/api/stalker/resolve',
    {
      ...params,
      hlsMode: settings.hlsModeEnabled,
      stalkerhekEnabled: settings.stalkerhekEnabled,
    },
    settings
  );

  // Prefix relative proxy paths when talking to a dedicated webOS or custom proxy URL
  const base = getApiBase(settings);
  if (info.playUrl.startsWith('/') && base) {
    return {
      ...info,
      playUrl: `${base}${info.playUrl}`,
    };
  }
  return info;
}

export async function destroyProxySession(
  sessionId: string | undefined,
  settings: Pick<AppSettings, 'proxyBaseUrl'>
): Promise<void> {
  if (!sessionId) return;
  try {
    const base = getApiBase(settings);
    await fetch(`${base}/api/stalkerhek/session/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  } catch {
    // Non-fatal cleanup
  }
}

export function getProxiedImageUrl(
  rawUrl: string | null | undefined,
  portal: StalkerPortal | undefined,
  settings: Pick<AppSettings, 'proxyBaseUrl'>
): string | null {
  if (!rawUrl) return null;
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('./') || rawUrl.startsWith('/brand/')) {
    return rawUrl;
  }
  const base = getApiBase(settings);
  const mac = encodeURIComponent(portal?.macAddress || '00:1A:79:00:00:00');
  return `${base}/api/stalker/image?url=${encodeURIComponent(rawUrl)}&mac=${mac}`;
}

export async function checkProxyHealth(
  settings: Pick<AppSettings, 'proxyBaseUrl'>
): Promise<{ ok: boolean; activeSessions?: number }> {
  try {
    const base = getApiBase(settings);
    const res = await fetch(`${base}/api/health`);
    if (!res.ok) return { ok: false };
    const json = (await res.json()) as { ok?: boolean; activeSessions?: number };
    return { ok: Boolean(json.ok), activeSessions: json.activeSessions };
  } catch {
    return { ok: false };
  }
}
