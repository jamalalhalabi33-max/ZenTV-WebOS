import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { Readable } from 'node:stream';
import type { StalkerMediaType, StalkerPortal } from '../src/types.ts';
import {
  assertSafeExternalUrl,
  buildPortalHeaders,
  createStreamLink,
  sameRootDomain,
  sendWatchdogHeartbeat,
} from './stalkerEngine.ts';

export interface StalkerHekSession {
  id: string;
  portal: StalkerPortal;
  mediaType: StalkerMediaType;
  cmd: string;
  seriesNumber?: number;
  streamId?: string;
  hlsMode: boolean;
  stalkerhekEnabled: boolean;
  upstreamUrl: string;
  streamKind: 'hls' | 'mpegts' | 'file';
  hlsStrategy: string;
  lastRefreshedAt: number;
  watchdogTimer?: NodeJS.Timeout;
  createdAt: number;
}

const sessions = new Map<string, StalkerHekSession>();
const hostStrategyCache = new Map<string, string>();
const SESSION_TTL_MS = 1000 * 60 * 60; // 1 hour idle cleanup
const LINK_REFRESH_COOLDOWN_MS = 10_000;

function cleanupExpiredSessions() {
  const now = Date.now();
  for (const [id, session] of sessions.entries()) {
    if (now - session.lastRefreshedAt > SESSION_TTL_MS) {
      if (session.watchdogTimer) clearInterval(session.watchdogTimer);
      sessions.delete(id);
    }
  }
}

function splitUrlParts(rawUrl: string) {
  const hashIdx = rawUrl.indexOf('#');
  const withoutFrag = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
  const fragment = hashIdx >= 0 ? rawUrl.slice(hashIdx) : '';
  const qIdx = withoutFrag.indexOf('?');
  const basePath = qIdx >= 0 ? withoutFrag.slice(0, qIdx) : withoutFrag;
  const query = qIdx >= 0 ? withoutFrag.slice(qIdx + 1) : '';
  return { basePath, query, fragment };
}

function parseQuery(query: string): Array<[string, string]> {
  if (!query) return [];
  return query
    .split('&')
    .filter(Boolean)
    .map((seg) => {
      const eq = seg.indexOf('=');
      return eq >= 0 ? [seg.slice(0, eq), seg.slice(eq + 1)] : [seg, ''];
    });
}

function setQueryParam(pairs: Array<[string, string]>, key: string, value: string): string {
  let replaced = false;
  const next = pairs.map(([k, v]) => {
    if (k.toLowerCase() === key.toLowerCase()) {
      replaced = true;
      return `${k}=${value}`;
    }
    return v ? `${k}=${v}` : k;
  });
  if (!replaced) next.push(`${key}=${value}`);
  return next.join('&');
}

export function buildHlsCandidates(rawUrl: string): Array<{ url: string; strategy: string }> {
  const { basePath, query, fragment } = splitUrlParts(rawUrl);
  const pairs = parseQuery(query);
  const out: Array<{ url: string; strategy: string }> = [];
  const seen = new Set<string>();

  const push = (url: string, strategy: string) => {
    if (!seen.has(url)) {
      seen.add(url);
      out.push({ url, strategy });
    }
  };

  push(rawUrl, 'original');

  const formatKeys = ['extension', 'output', 'format', 'type', 'container', 'mode', 'protocol'];
  for (const key of formatKeys) {
    if (pairs.some(([k]) => k.toLowerCase() === key)) {
      const values = ['type', 'mode', 'protocol'].includes(key) ? ['hls', 'm3u8'] : ['m3u8', 'hls'];
      for (const val of values) {
        push(`${basePath}?${setQueryParam(pairs, key, val)}${fragment}`, `replace:${key}=${val}`);
      }
    }
  }

  // .ts -> .m3u8 path swap
  if (/\.ts$/i.test(basePath)) {
    const qPart = query ? `?${query}` : '';
    push(`${basePath.replace(/\.ts$/i, '.m3u8')}${qPart}${fragment}`, 'path:.ts->.m3u8');
  } else if (!/\.m3u8?$/i.test(basePath) && !basePath.endsWith('/') && !/\.php$/i.test(basePath)) {
    const qPart = query ? `?${query}` : '';
    push(`${basePath}.m3u8${qPart}${fragment}`, 'path:+.m3u8');
  }

  // Common append parameters (extension, output, format, type)
  for (const [key, val] of [
    ['extension', 'm3u8'],
    ['output', 'm3u8'],
    ['format', 'm3u8'],
    ['type', 'hls'],
  ] as const) {
    push(`${basePath}?${setQueryParam(pairs, key, val)}${fragment}`, `append:${key}=${val}`);
  }

  return out;
}

function classifyBuffer(buf: Uint8Array): 'hls' | 'mpegts' | 'invalid' | 'unknown' {
  if (!buf.length) return 'unknown';
  // Raw MPEG-TS starts with sync byte 0x47 every 188 bytes
  if (buf[0] === 0x47 && (buf.length < 189 || buf[188] === 0x47)) {
    return 'mpegts';
  }
  const text = Buffer.from(buf.slice(0, Math.min(buf.length, 1024)))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart();
  if (!text) return 'unknown';
  if (
    /^#EXTM3U/i.test(text) ||
    /#EXT-X-STREAM-INF/i.test(text) ||
    /#EXT-X-TARGETDURATION/i.test(text) ||
    /#EXTINF:/i.test(text)
  ) {
    return 'hls';
  }
  if (/^<!doctype|^<html|^\{/i.test(text)) {
    return 'invalid';
  }
  return 'unknown';
}

export async function fetchWithSafeRedirects(
  targetUrl: string,
  baseHeaders: Record<string, string>,
  extraHeaders: Record<string, string> = {},
  timeoutMs = 20_000,
  maxRedirects = 5
): Promise<{ response: globalThis.Response; finalUrl: string }> {
  let currentUrl = targetUrl;
  let initialHost = new URL(targetUrl).hostname;
  let headers: Record<string, string> = {
    ...baseHeaders,
    ...extraHeaders,
    'Accept-Encoding': 'identity',
  };

  for (let i = 0; i <= maxRedirects; i++) {
    await assertSafeExternalUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: globalThis.Response;
    try {
      res = await fetch(currentUrl, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
    clearTimeout(timer);

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return { response: res, finalUrl: currentUrl };
      const nextUrl = new URL(loc, currentUrl).toString();
      const nextHost = new URL(nextUrl).hostname;
      if (!sameRootDomain(initialHost, nextHost)) {
        // Strip portal credentials on cross-domain CDN redirects (StalkerHek rule)
        const sanitized: Record<string, string> = {
          'Accept-Encoding': 'identity',
        };
        if (headers['User-Agent']) sanitized['User-Agent'] = headers['User-Agent'];
        if (headers.Range) sanitized.Range = headers.Range;
        headers = sanitized;
      }
      initialHost = nextHost;
      currentUrl = nextUrl;
      continue;
    }

    return { response: res, finalUrl: currentUrl };
  }

  throw new Error('Too many redirects while resolving stream.');
}

function revertToTsIfLivePlay(rawUrl: string): string {
  const lower = rawUrl.toLowerCase();
  if (!lower.includes('/play/live.php')) return rawUrl;
  const { basePath, query, fragment } = splitUrlParts(rawUrl);
  if (!query) return rawUrl;
  const pairs = parseQuery(query);
  let changed = false;
  const rebuilt = pairs.map(([k, v]) => {
    if (k.toLowerCase() === 'extension' && (v.toLowerCase() === 'm3u8' || v.toLowerCase() === 'hls')) {
      changed = true;
      return `${k}=ts`;
    }
    return v ? `${k}=${v}` : k;
  });
  return changed ? `${basePath}?${rebuilt.join('&')}${fragment}` : rawUrl;
}

async function readProbeSample(response: globalThis.Response, maxBytes = 2048, timeoutMs = 4_500): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  try {
    const readLoop = (async () => {
      while (total < maxBytes) {
        const { value, done } = await reader.read();
        if (done || !value || !value.length) break;
        chunks.push(value);
        total += value.length;
        if (total >= 189 && chunks[0][0] === 0x47) break;
        const preview = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '').trimStart();
        if (preview.length >= 16 && (/^#EXTM3U/i.test(preview) || /^<!doctype|^<html|^\{/i.test(preview))) {
          break;
        }
      }
    })();

    const deadline = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        void reader.cancel().catch(() => {});
        reject(new Error('Probe read timed out'));
      }, timeoutMs);
    });

    await Promise.race([readLoop, deadline]);
  } catch {
    // Return whatever sample bytes we collected before timeout/error.
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    await reader.cancel().catch(() => {});
  }

  return total > 0 ? Buffer.concat(chunks) : new Uint8Array(0);
}

function isValidM3u8Text(text: string): boolean {
  const cleaned = text.replace(/^\uFEFF/, '').trimStart();
  return /^#EXTM3U/i.test(cleaned) || /#EXT-X-TARGETDURATION|#EXT-X-STREAM-INF|#EXTINF:/i.test(cleaned);
}

async function resolveBestStreamUrl(
  rawUrl: string,
  portal: StalkerPortal,
  mediaType: StalkerMediaType,
  hlsMode: boolean
): Promise<{ url: string; streamKind: 'hls' | 'mpegts' | 'file'; strategy: string }> {
  const lowerPath = rawUrl.split('?')[0].toLowerCase();
  if (mediaType !== 'itv' && /\.(mp4|mkv|avi|mov|webm)$/i.test(lowerPath)) {
    return { url: rawUrl, streamKind: 'file', strategy: 'direct-vod' };
  }
  if (/\.m3u8?(\?|$)/i.test(rawUrl) && !hlsMode) {
    return { url: rawUrl, streamKind: 'hls', strategy: 'native-m3u8' };
  }

  const headers = buildPortalHeaders(portal, portal.lastToken);
  if (!hlsMode || mediaType !== 'itv') {
    if (/\.m3u8?(\?|$)/i.test(rawUrl)) {
      return { url: rawUrl, streamKind: 'hls', strategy: 'direct-m3u8' };
    }
    return {
      url: rawUrl,
      streamKind: mediaType === 'itv' ? 'mpegts' : 'file',
      strategy: 'direct-ts',
    };
  }

  const parsedOrigin = new URL(rawUrl).origin;
  const cachedStrategy = hostStrategyCache.get(parsedOrigin);
  let candidates = buildHlsCandidates(rawUrl);
  if (cachedStrategy) {
    const preferred = candidates.filter((c) => c.strategy === cachedStrategy);
    const rest = candidates.filter((c) => c.strategy !== cachedStrategy);
    candidates = [...preferred, ...rest];
  }

  let confirmedTsUrl: string | null = null;

  for (const candidate of candidates.slice(0, 7)) {
    try {
      const { response, finalUrl } = await fetchWithSafeRedirects(candidate.url, headers, {}, 6_500);
      if (!response.ok || !response.body) {
        continue;
      }
      const sample = await readProbeSample(response, 2048, 4_500);
      if (!sample.length) continue;

      const kind = classifyBuffer(sample);
      if (kind === 'hls') {
        hostStrategyCache.set(parsedOrigin, candidate.strategy);
        return { url: finalUrl, streamKind: 'hls', strategy: candidate.strategy };
      }
      if (kind === 'mpegts' && !confirmedTsUrl) {
        confirmedTsUrl = finalUrl;
      }
    } catch {
      // Try next HLS strategy
    }
  }

  // CRITICAL: if HLS probing failed, fall back to a working MPEG-TS URL rather than leaving extension=m3u8
  return {
    url: confirmedTsUrl || revertToTsIfLivePlay(rawUrl),
    streamKind: 'mpegts',
    strategy: 'fallback-mpegts',
  };
}

export function rewriteM3u8Playlist(
  playlistText: string,
  basePlaylistUrl: string,
  proxySubPrefix: string,
  proxySegPrefix: string
): string {
  const lines = playlistText.split(/\r?\n/);
  const out: string[] = [];
  let expectVariantPlaylist = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      out.push(line);
      continue;
    }

    if (trimmed.startsWith('#')) {
      if (/^#EXT-X-STREAM-INF/i.test(trimmed)) {
        expectVariantPlaylist = true;
      }
      // Rewrite URI="..." attributes inside EXT-X-KEY, EXT-X-MAP, EXT-X-MEDIA, etc.
      const rewritten = trimmed.replace(/URI="([^"]+)"/g, (_match, rawUri: string) => {
        try {
          const abs = new URL(rawUri, basePlaylistUrl).toString();
          const isPlaylist = /\.m3u8?(\?|$)/i.test(abs);
          const prefix = isPlaylist ? proxySubPrefix : proxySegPrefix;
          return `URI="${prefix}${encodeURIComponent(abs)}"`;
        } catch {
          return _match;
        }
      });
      out.push(rewritten);
      continue;
    }

    // Media segment or child playlist line
    try {
      const abs = new URL(trimmed, basePlaylistUrl).toString();
      const isPlaylist = expectVariantPlaylist || /\.m3u8?(\?|$)/i.test(abs);
      expectVariantPlaylist = false;
      const prefix = isPlaylist ? proxySubPrefix : proxySegPrefix;
      out.push(`${prefix}${encodeURIComponent(abs)}`);
    } catch {
      expectVariantPlaylist = false;
      out.push(line);
    }
  }

  return out.join('\n');
}

export async function createStalkerHekSession(params: {
  portal: StalkerPortal;
  mediaType: StalkerMediaType;
  cmd: string;
  seriesNumber?: number;
  streamId?: string;
  hlsMode: boolean;
  stalkerhekEnabled: boolean;
}): Promise<StalkerHekSession> {
  cleanupExpiredSessions();

  const { url: rawUpstream, portal: updatedPortal } = await createStreamLink({
    portal: params.portal,
    mediaType: params.mediaType,
    cmd: params.cmd,
    seriesNumber: params.seriesNumber,
    streamId: params.streamId,
    preferM3u8: params.hlsMode,
  });

  const resolved = await resolveBestStreamUrl(
    rawUpstream,
    updatedPortal,
    params.mediaType,
    params.hlsMode
  );

  const id = crypto.randomBytes(12).toString('hex');
  const session: StalkerHekSession = {
    id,
    portal: updatedPortal,
    mediaType: params.mediaType,
    cmd: params.cmd,
    seriesNumber: params.seriesNumber,
    streamId: params.streamId,
    hlsMode: params.hlsMode,
    stalkerhekEnabled: params.stalkerhekEnabled,
    upstreamUrl: resolved.url,
    streamKind: resolved.streamKind,
    hlsStrategy: resolved.strategy,
    lastRefreshedAt: Date.now(),
    createdAt: Date.now(),
  };

  if (params.stalkerhekEnabled) {
    // Active watchdog heartbeat every 25s using latest session.portal token
    session.watchdogTimer = setInterval(() => {
      void sendWatchdogHeartbeat(session.portal);
    }, 25_000);
    session.watchdogTimer.unref?.();
  }

  sessions.set(id, session);
  return session;
}

export function getStalkerHekSession(id: string): StalkerHekSession | undefined {
  return sessions.get(id);
}

export function destroyStalkerHekSession(id: string): boolean {
  const session = sessions.get(id);
  if (!session) return false;
  if (session.watchdogTimer) clearInterval(session.watchdogTimer);
  sessions.delete(id);
  return true;
}

export function getStalkerHekStats() {
  cleanupExpiredSessions();
  return {
    activeSessions: sessions.size,
    cachedHostStrategies: hostStrategyCache.size,
  };
}

async function refreshSessionLinkIfNeeded(session: StalkerHekSession): Promise<boolean> {
  if (Date.now() - session.lastRefreshedAt < LINK_REFRESH_COOLDOWN_MS) {
    return false;
  }
  try {
    const { url, portal } = await createStreamLink({
      portal: session.portal,
      mediaType: session.mediaType,
      cmd: session.cmd,
      seriesNumber: session.seriesNumber,
      streamId: session.streamId,
      preferM3u8: session.hlsMode,
    });
    const resolved = await resolveBestStreamUrl(url, portal, session.mediaType, session.hlsMode);
    session.portal = portal;
    session.upstreamUrl = resolved.url;
    session.streamKind = resolved.streamKind;
    session.hlsStrategy = resolved.strategy;
    session.lastRefreshedAt = Date.now();
    return true;
  } catch {
    return false;
  }
}

function getBasePrefix(req: Request, sessionId: string): { sub: string; seg: string } {
  const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.get('host');
  const origin = `${proto}://${host}`;
  return {
    sub: `${origin}/api/stalkerhek/live/${sessionId}/sub?url=`,
    seg: `${origin}/api/stalkerhek/live/${sessionId}/seg?url=`,
  };
}

export async function handleIndexPlaylist(req: Request, res: Response): Promise<void> {
  const session = getStalkerHekSession(String(req.params.sessionId || ''));
  if (!session) {
    res.status(404).send('StalkerHek session expired or not found');
    return;
  }

  let result: { response: globalThis.Response; finalUrl: string };
  let text = '';
  try {
    result = await fetchWithSafeRedirects(
      session.upstreamUrl,
      buildMediaHeadersForTarget(session, session.upstreamUrl)
    );
    if (result.response.ok) {
      text = await result.response.text();
    }
    if (!result.response.ok || !isValidM3u8Text(text)) {
      const shouldRefresh =
        [401, 403, 404, 410].includes(result.response.status) || !isValidM3u8Text(text);
      if (shouldRefresh) {
        const refreshed = await refreshSessionLinkIfNeeded(session);
        if (refreshed) {
          result = await fetchWithSafeRedirects(
            session.upstreamUrl,
            buildMediaHeadersForTarget(session, session.upstreamUrl)
          );
          if (result.response.ok) {
            text = await result.response.text();
          }
        }
      }
    }
  } catch (err) {
    res.status(502).send(err instanceof Error ? err.message : 'Upstream fetch failed');
    return;
  }

  if (!result.response.ok || !isValidM3u8Text(text)) {
    res.status(result.response.ok ? 502 : result.response.status).send('Upstream returned an invalid playlist');
    return;
  }

  session.lastRefreshedAt = Date.now();
  const { sub, seg } = getBasePrefix(req, session.id);
  const rewritten = rewriteM3u8Playlist(text, result.finalUrl, sub, seg);

  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.status(200).send(rewritten);
}

function buildMediaHeadersForTarget(
  session: StalkerHekSession,
  targetUrl: string,
  extraHeaders: Record<string, string> = {}
): Record<string, string> {
  let samePortalHost = true;
  try {
    const portalHost = new URL(session.portal.endpointUrl || session.portal.portalUrl).hostname;
    const targetHost = new URL(targetUrl).hostname;
    if (portalHost && targetHost) {
      samePortalHost = sameRootDomain(portalHost, targetHost);
    }
  } catch {
    samePortalHost = false;
  }

  if (samePortalHost) {
    return buildPortalHeaders(session.portal, session.portal.lastToken);
  }
  const portalHeaders = buildPortalHeaders(session.portal, session.portal.lastToken);
  return {
    'User-Agent': portalHeaders['User-Agent'],
    Accept: '*/*',
    ...extraHeaders,
  };
}

export async function handleSubPlaylist(req: Request, res: Response): Promise<void> {
  const session = getStalkerHekSession(String(req.params.sessionId || ''));
  if (!session) {
    res.status(404).send('Session not found');
    return;
  }
  const targetUrl = String(req.query.url || '');
  if (!targetUrl) {
    res.status(400).send('Missing url parameter');
    return;
  }

  try {
    const { response, finalUrl } = await fetchWithSafeRedirects(
      targetUrl,
      buildMediaHeadersForTarget(session, targetUrl)
    );
    if (!response.ok) {
      res.status(response.status).send('Upstream sub-playlist error');
      return;
    }
    const text = await response.text();
    if (!isValidM3u8Text(text)) {
      res.status(502).send('Upstream returned invalid sub-playlist');
      return;
    }
    session.lastRefreshedAt = Date.now();
    const { sub, seg } = getBasePrefix(req, session.id);
    const rewritten = rewriteM3u8Playlist(text, finalUrl, sub, seg);

    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.status(200).send(rewritten);
  } catch (err) {
    res.status(502).send(err instanceof Error ? err.message : 'Sub-playlist proxy error');
  }
}

export async function handleMediaProxy(req: Request, res: Response, forceSessionUrl = false): Promise<void> {
  const session = getStalkerHekSession(String(req.params.sessionId || ''));
  if (!session) {
    res.status(404).send('Session not found');
    return;
  }
  const targetUrl = forceSessionUrl ? session.upstreamUrl : String(req.query.url || '');
  if (!targetUrl) {
    res.status(400).send('Missing url parameter');
    return;
  }

  const extraHeaders: Record<string, string> = {};
  if (req.headers.range) {
    extraHeaders.Range = String(req.headers.range);
  }

  try {
    let { response } = await fetchWithSafeRedirects(
      targetUrl,
      buildMediaHeadersForTarget(session, targetUrl),
      extraHeaders,
      30_000
    );
    if (forceSessionUrl && [401, 403, 404, 410].includes(response.status)) {
      const refreshed = await refreshSessionLinkIfNeeded(session);
      if (refreshed) {
        ({ response } = await fetchWithSafeRedirects(
          session.upstreamUrl,
          buildMediaHeadersForTarget(session, session.upstreamUrl),
          extraHeaders,
          30_000
        ));
      }
    }

    if (!response.ok || !response.body) {
      res.status(response.status || 502).send('Upstream media error');
      return;
    }

    session.lastRefreshedAt = Date.now();
    res.status(response.status);
    res.setHeader('Access-Control-Allow-Origin', '*');
    const contentType = response.headers.get('content-type');
    if (contentType) res.setHeader('Content-Type', contentType);
    const contentLength = response.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = response.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);
    const acceptRanges = response.headers.get('accept-ranges');
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);

    const nodeStream = Readable.fromWeb(response.body as unknown as import('stream/web').ReadableStream);
    nodeStream.on('error', () => {
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.destroy();
      }
    });
    res.on('close', () => {
      if (!res.writableEnded) {
        nodeStream.destroy();
      }
    });
    nodeStream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).send(err instanceof Error ? err.message : 'Media proxy error');
    }
  }
}
