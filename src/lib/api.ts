import type {
  AppSettings,
  BeinScheduleEntry,
  MatchSourceMode,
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
const WEBOS_PROXY_BASE = 'http://127.0.0.1:17788';
let webOsServiceStarted = false;
let webOsBootPromise: Promise<boolean> | null = null;

interface PalmBridgeInstance {
  onservicecallback: ((msg: string) => void) | null;
  call: (uri: string, payload: string) => void;
  cancel?: () => void;
}

declare global {
  interface Window {
    __zentvLunaBridge?: PalmBridgeInstance | null;
    __zentvLunaSub?: { cancel?: () => void } | null;
  }
}

export function getApiBase(): string {
  if (isWebOsRuntime()) return WEBOS_PROXY_BASE;
  return '';
}

async function waitForLocalProxyHealth(timeoutMs = 1800): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${WEBOS_PROXY_BASE}/api/health`, { method: 'GET', cache: 'no-store' });
      if (res.ok) return true;
    } catch {
      // Wait for local HTTP listener to finish binding
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  return false;
}

function invokeLunaStart(): Promise<boolean> {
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
        ) => { cancel?: () => void } | void;
      };
    };
    PalmServiceBridge?: new () => PalmBridgeInstance;
  };

  if (w.webOS?.service?.request) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      const timer = window.setTimeout(() => done(false), 3000);
      try {
        const sub = w.webOS!.service!.request(WEBOS_SERVICE_URI, {
          method: 'start',
          parameters: { subscribe: true },
          onSuccess: () => {
            window.clearTimeout(timer);
            done(true);
          },
          onFailure: () => {
            window.clearTimeout(timer);
            done(false);
          },
        });
        if (sub && typeof sub === 'object') {
          window.__zentvLunaSub = sub;
        }
      } catch {
        window.clearTimeout(timer);
        done(false);
      }
    });
  }

  if (typeof w.PalmServiceBridge === 'function') {
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      const timer = window.setTimeout(() => done(false), 3000);
      try {
        try {
          window.__zentvLunaBridge?.cancel?.();
        } catch {
          // Ignore prior bridge cleanup errors
        }
        const bridge = new w.PalmServiceBridge!();
        window.__zentvLunaBridge = bridge;
        bridge.onservicecallback = (msg: string) => {
          window.clearTimeout(timer);
          try {
            const parsed = JSON.parse(msg) as { returnValue?: boolean; ok?: boolean };
            if (parsed.returnValue === false) {
              done(false);
              return;
            }
          } catch {
            // Treat non-error callback as started and confirm via health check
          }
          done(true);
        };
        bridge.call(`${WEBOS_SERVICE_URI}/start`, JSON.stringify({ subscribe: true }));
      } catch {
        window.clearTimeout(timer);
        done(false);
      }
    });
  }

  return Promise.resolve(false);
}

export function ensureWebOsProxyService(forceRestart = false): Promise<boolean> {
  if (!isWebOsRuntime()) return Promise.resolve(false);
  if (webOsServiceStarted && !forceRestart) return Promise.resolve(true);
  if (webOsBootPromise && !forceRestart) return webOsBootPromise;

  webOsBootPromise = (async () => {
    // Fast-path: already listening (e.g. hot reload or existing service instance)
    if (!forceRestart && (await waitForLocalProxyHealth(250))) {
      webOsServiceStarted = true;
      return true;
    }

    const launched = await invokeLunaStart();
    if (!launched) {
      webOsServiceStarted = await waitForLocalProxyHealth(600);
      return webOsServiceStarted;
    }

    const healthy = await waitForLocalProxyHealth(2000);
    webOsServiceStarted = healthy;
    return healthy;
  })().finally(() => {
    webOsBootPromise = null;
  });

  return webOsBootPromise;
}

async function fetchWithWebOsRecovery(input: string, init: RequestInit): Promise<Response> {
  if (isWebOsRuntime()) {
    await ensureWebOsProxyService();
  }
  try {
    return await fetch(input, init);
  } catch (err) {
    if (!isWebOsRuntime()) throw err;
    webOsServiceStarted = false;
    const recovered = await ensureWebOsProxyService(true);
    if (!recovered) throw err;
    return await fetch(input, init);
  }
}

async function apiPost<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const base = getApiBase();
  const res = await fetchWithWebOsRecovery(`${base}${path}`, {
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
  const base = getApiBase();
  const res = await fetchWithWebOsRecovery(`${base}${path}`, {
    method: 'GET',
    cache: 'no-store',
  });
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

export async function fetchMatches(
  mode: MatchSourceMode = 'default'
): Promise<{ matches: SportMatch[]; fetchedAt: number }> {
  const qs = mode === 'bein_ar' ? '?mode=bein_ar' : '';
  return apiGet(`/api/matches${qs}`);
}

export async function fetchBeinSchedule(
  forceRefresh = false
): Promise<{ entries: BeinScheduleEntry[]; fetchedAt: number; expiresAt: number }> {
  const qs = forceRefresh ? '?refresh=1' : '';
  return apiGet(`/api/matches/bein-schedule${qs}`);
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

