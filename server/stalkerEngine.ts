import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import type {
  StalkerCategory,
  StalkerItemKind,
  StalkerMediaItem,
  StalkerMediaType,
  StalkerPageResult,
  StalkerPortal,
  StbModel,
} from '../src/types.ts';
import { STB_PROFILES } from '../src/types.ts';

export interface PortalAuthResult {
  portal: StalkerPortal;
  endpointUrl: string;
  token: string;
  stbModel: StbModel;
  watchdogTimeoutSec: number;
}

const REQUEST_TIMEOUT_MS = 18_000;

function isPrivateOrBlockedIp(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 0 || a === 127) return true; // loopback / unspecified
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }
  if (net.isIPv6(clean)) {
    const lower = clean.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
      return true;
    }
    return false;
  }
  return false;
}

export async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS URLs are allowed.');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname === 'metadata.google.internal' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Access to local or internal hosts is blocked.');
  }
  if (net.isIP(hostname) && isPrivateOrBlockedIp(hostname)) {
    throw new Error('Access to loopback or link-local addresses is blocked.');
  }
  try {
    const resolved = await dns.lookup(hostname, { all: true, verbatim: false });
    if (resolved.some((entry) => isPrivateOrBlockedIp(entry.address))) {
      throw new Error('Target host resolves to a restricted address.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('restricted')) {
      throw err;
    }
    // Allow DNS errors to surface naturally from fetch if host does not exist
  }
  return parsed;
}

export function normalizeMac(raw: string): string | null {
  const hex = raw.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (hex.length !== 12) return null;
  return hex.match(/.{2}/g)!.join(':');
}

export function deriveSerialNumber(mac: string): string {
  return crypto.createHash('md5').update(mac.toUpperCase()).digest('hex').slice(0, 13).toUpperCase();
}

export function deriveDeviceId(mac: string, salt = ''): string {
  return crypto.createHash('sha256').update(`${mac.toUpperCase()}${salt}`).digest('hex').toUpperCase();
}

export function getStbProfile(model?: string | null) {
  const clean = (model || 'MAG420').trim().toUpperCase().replace(/[\s-]/g, '');
  return STB_PROFILES.find((p) => p.model === clean) || STB_PROFILES[0];
}

export function getStbFallbackOrder(preferred?: string | null) {
  const primary = getStbProfile(preferred);
  return [primary, ...STB_PROFILES.filter((p) => p.model !== primary.model)];
}

export function normalizePortalInput(rawUrl: string): string {
  let clean = rawUrl.trim();
  if (!clean) return '';
  if (!/^https?:\/\//i.test(clean)) {
    clean = `http://${clean}`;
  }
  try {
    const parsed = new URL(clean);
    return parsed.toString();
  } catch {
    return clean;
  }
}

export function extractPortalOrigin(rawUrl: string): string {
  try {
    const parsed = new URL(normalizePortalInput(rawUrl));
    return parsed.origin;
  } catch {
    return '';
  }
}

export function buildEndpointCandidates(rawPortalUrl: string, cachedEndpoint?: string | null): string[] {
  const normalized = normalizePortalInput(rawPortalUrl);
  if (!normalized) return [];
  const candidates = new Set<string>();

  if (cachedEndpoint && cachedEndpoint.trim()) {
    candidates.add(cachedEndpoint.trim());
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return Array.from(candidates);
  }

  const origin = parsed.origin;
  let path = parsed.pathname.replace(/\/+$/, '');

  if (/\.php$/i.test(path)) {
    candidates.add(`${origin}${path}`);
  }
  if (/\/index\.html$/i.test(path)) {
    path = path.replace(/\/index\.html$/i, '');
  }
  if (/\/c$/i.test(path)) {
    path = path.slice(0, -2);
  } else if (/\/server\/load\.php$/i.test(path)) {
    path = path.slice(0, -'/server/load.php'.length);
  } else if (/\/portal\.php$/i.test(path)) {
    path = path.slice(0, -'/portal.php'.length);
  }
  path = path.replace(/\/+$/, '');

  if (path) {
    if (/\/stalker_portal$/i.test(path)) {
      candidates.add(`${origin}${path}/server/load.php`);
      candidates.add(`${origin}${path}/portal.php`);
    } else {
      candidates.add(`${origin}${path}/portal.php`);
      candidates.add(`${origin}${path}/server/load.php`);
      candidates.add(`${origin}${path}/stalker_portal/server/load.php`);
    }
  }

  candidates.add(`${origin}/portal.php`);
  candidates.add(`${origin}/server/load.php`);
  candidates.add(`${origin}/stalker_portal/server/load.php`);
  candidates.add(`${origin}/c/server/load.php`);

  return Array.from(candidates);
}

export function buildRefererUrl(portalUrl: string, endpointUrl?: string | null): string {
  const source = (endpointUrl || portalUrl || '')
    .split('/server/load.php')[0]
    .split('/portal.php')[0]
    .replace(/\/+$/, '');
  if (!source) return '';
  return source.endsWith('/c') ? `${source}/` : `${source}/c/`;
}

export function sameRootDomain(hostA: string, hostB: string): boolean {
  const a = hostA.toLowerCase().replace(/\.$/, '');
  const b = hostB.toLowerCase().replace(/\.$/, '');
  if (!a || !b) return false;
  if (a === b) return true;
  if (net.isIP(a) || net.isIP(b)) return a === b;
  const partsA = a.split('.');
  const partsB = b.split('.');
  if (partsA.length < 2 || partsB.length < 2) return a === b;
  const rootA = partsA.slice(-2).join('.');
  const rootB = partsB.slice(-2).join('.');
  return rootA === rootB;
}

export function buildPortalHeaders(
  portal: Pick<StalkerPortal, 'macAddress' | 'portalUrl' | 'endpointUrl' | 'lastToken' | 'stbModel'>,
  tokenOverride?: string | null
): Record<string, string> {
  const profile = getStbProfile(portal.stbModel);
  const mac = normalizeMac(portal.macAddress) || portal.macAddress.trim();
  const token = (tokenOverride ?? portal.lastToken ?? '').trim();
  const referer = buildRefererUrl(portal.portalUrl, portal.endpointUrl);

  const headers: Record<string, string> = {
    'User-Agent': profile.userAgent,
    'X-User-Agent': profile.xUserAgent,
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Cache-Control': 'no-cache',
    Pragma: 'no-cache',
    Cookie: `mac=${mac}; stb_lang=en; timezone=UTC`,
  };
  if (referer) {
    headers.Referer = referer;
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export function cleanCommandPrefix(rawCmd: string): string {
  let s = (rawCmd || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&');

  for (const prefix of ['ffmpeg ', 'ffrt ', 'ffrt2 ', 'ffrt3 ', 'ffrt4 ', 'auto ']) {
    if (s.toLowerCase().startsWith(prefix)) {
      s = s.slice(prefix.length).trimStart();
    }
  }

  const httpIdx = s.search(/https?:\/\//i);
  if (httpIdx >= 0) {
    const tail = s.slice(httpIdx).trim();
    return tail.split(/\s+/)[0] || tail;
  }
  return s.trim();
}

export function repairPlayEndpointUrl(
  rawUrl: string,
  mac: string,
  fallbackStreamId = '',
  preferM3u8 = false
): string {
  const trimmed = (rawUrl || '').trim();
  const lower = trimmed.toLowerCase();
  const isPlayPhp =
    lower.includes('/play/live.php') ||
    lower.includes('/play/movie.php') ||
    lower.includes('/play/series.php') ||
    (lower.includes('/play/') && lower.includes('.php'));

  if (!isPlayPhp) return trimmed;

  const hashIdx = trimmed.indexOf('#');
  const withoutFrag = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const frag = hashIdx >= 0 ? trimmed.slice(hashIdx) : '';
  const qIdx = withoutFrag.indexOf('?');
  if (qIdx < 0) return trimmed;

  const base = withoutFrag.slice(0, qIdx);
  const query = withoutFrag.slice(qIdx + 1);
  const isLivePlay = base.toLowerCase().includes('/play/live.php');
  const cleanMac = mac.trim();

  const pairs = query
    .split('&')
    .filter(Boolean)
    .map((segment) => {
      const eq = segment.indexOf('=');
      if (eq < 0) return [segment, ''] as [string, string];
      return [segment.slice(0, eq), segment.slice(eq + 1)] as [string, string];
    });

  const rebuilt = pairs.map(([k, v]) => {
    const lk = k.toLowerCase();
    if (lk === 'mac' && cleanMac && (!v.trim() || v.toLowerCase().includes('%3a'))) {
      return `${k}=${cleanMac}`;
    }
    if (lk === 'stream' && !v.trim() && fallbackStreamId.trim()) {
      return `${k}=${fallbackStreamId.trim()}`;
    }
    if (lk === 'extension' && isLivePlay) {
      const extL = v.trim().toLowerCase();
      if (!extL || extL === 'null' || extL === 'undefined' || extL === 'hls') {
        return `${k}=${preferM3u8 ? 'm3u8' : 'ts'}`;
      }
      if (extL === 'ts' && preferM3u8) {
        return `${k}=m3u8`;
      }
      if (extL === 'm3u8' && !preferM3u8) {
        return `${k}=ts`;
      }
    }
    return `${k}=${v.replace(/ /g, '%20')}`;
  });

  return `${base}?${rebuilt.join('&')}${frag}`;
}

export function resolveAssetUrl(
  portalOrigin: string,
  rawPath?: string | null,
  mediaType?: StalkerMediaType
): string | null {
  const clean = (rawPath || '').trim();
  if (!clean || clean === 'null' || clean === 'undefined') return null;
  if (/^https?:\/\//i.test(clean)) return clean;
  if (clean.startsWith('//')) return `http:${clean}`;
  if (!portalOrigin) return null;
  if (clean.startsWith('/')) return `${portalOrigin}${clean}`;
  if (mediaType === 'itv') {
    return `${portalOrigin}/stalker_portal/misc/logos/320/${clean}`;
  }
  return `${portalOrigin}/${clean}`;
}

async function fetchJsonWithTimeout(url: string, headers: Record<string, string>): Promise<Record<string, unknown>> {
  await assertSafeExternalUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Portal returned HTTP ${res.status}`);
    }
    const trimmed = text.trim();
    if (!trimmed) {
      throw new Error('Portal returned empty response');
    }
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Unexpected portal response');
    }
    return parsed as Record<string, unknown>;
  } finally {
    clearTimeout(timer);
  }
}

function detectHintedStbModel(profJs: Record<string, unknown>): StbModel | null {
  const candidates = [
    profJs.stb_type,
    profJs.default_stb_type,
    profJs.model,
    profJs.allowed_stb_types,
  ];
  for (const raw of candidates) {
    const text = Array.isArray(raw) ? raw.join(' ') : String(raw || '');
    const upper = text.toUpperCase();
    for (const p of STB_PROFILES) {
      if (upper.includes(p.model)) return p.model;
    }
  }
  return null;
}

export async function authenticatePortal(portal: StalkerPortal): Promise<PortalAuthResult> {
  const mac = normalizeMac(portal.macAddress);
  if (!mac) {
    throw new Error('Invalid MAC address.');
  }

  const normalizedUrl = normalizePortalInput(portal.portalUrl);
  const candidates = buildEndpointCandidates(normalizedUrl, portal.endpointUrl);
  if (!candidates.length) {
    throw new Error('Invalid Portal URL.');
  }

  const serialNumber = portal.serialNumber || deriveSerialNumber(mac);
  const deviceId = portal.deviceId || deriveDeviceId(mac);
  const modelsToTry = getStbFallbackOrder(portal.stbModel);

  let lastError = 'Could not reach portal endpoint.';
  let fallbackResult: PortalAuthResult | null = null;

  for (const endpoint of candidates) {
    let endpointResponded = false;
    for (const profile of modelsToTry) {
      const candidatePortal: StalkerPortal = {
        ...portal,
        portalUrl: normalizedUrl,
        endpointUrl: endpoint,
        macAddress: mac,
        serialNumber,
        deviceId,
        stbModel: profile.model,
      };
      try {
        const headers = buildPortalHeaders(candidatePortal, portal.lastToken || '');
        const handshakeUrl = `${endpoint}?type=stb&action=handshake&token=${encodeURIComponent(
          portal.lastToken || ''
        )}&JsHttpRequest=1-xml`;

        const hs = await fetchJsonWithTimeout(handshakeUrl, headers);
        endpointResponded = true;
        const js = (hs.js && typeof hs.js === 'object' ? hs.js : {}) as Record<string, unknown>;
        const token = String(js.token || portal.lastToken || '').trim();
        if (!token) {
          lastError = 'Portal did not return an authentication token.';
          continue;
        }

        const authedHeaders = buildPortalHeaders(candidatePortal, token);
        let watchdogTimeoutSec = 25;
        let profileVerified = false;
        let resolvedModel: StbModel = profile.model;

        try {
          const metrics = encodeURIComponent(
            JSON.stringify({
              mac,
              sn: serialNumber,
              type: 'STB',
              model: profile.model,
              uid: '',
              random: crypto.randomBytes(8).toString('hex'),
            })
          );
          const profileUrl =
            `${endpoint}?type=stb&action=get_profile&hd=1&ver=${encodeURIComponent(profile.imageDescription)}` +
            `&num_banks=2&sn=${encodeURIComponent(serialNumber)}&stb_type=${profile.model}` +
            `&image_version=${profile.imageVersion}&video_out=hdmi&device_id=${encodeURIComponent(deviceId)}` +
            `&device_id2=${encodeURIComponent(deriveDeviceId(mac, '_2'))}&signature=&auth_second_step=1` +
            `&hw_version=${profile.hwVersion}&not_valid_token=0&client_type=STB&hw_version_2=${profile.hwVersion}` +
            `&timestamp=${Math.floor(Date.now() / 1000)}&api_signature=${profile.apiSignature}` +
            `&metrics=${metrics}&JsHttpRequest=1-xml`;

          const profResp = await fetchJsonWithTimeout(profileUrl, authedHeaders);
          const profJs = (profResp.js && typeof profResp.js === 'object'
            ? profResp.js
            : {}) as Record<string, unknown>;
          const wt = Number(profJs.watchdog_timeout || 25);
          if (Number.isFinite(wt) && wt >= 10 && wt <= 180) {
            watchdogTimeoutSec = Math.round(wt);
          }
          const status = profJs.status;
          const hasProfileData =
            Boolean(profJs.id) ||
            Boolean(profJs.mac) ||
            Boolean(profJs.watchdog_timeout) ||
            status === 0 ||
            status === '0' ||
            status === 1 ||
            status === '1';

          if (hasProfileData && !profJs.msg) {
            profileVerified = true;
            const hinted = detectHintedStbModel(profJs);
            if (hinted) resolvedModel = hinted;
          }
        } catch {
          // Some portals omit get_profile while still accepting valid tokens.
        }

        const result: PortalAuthResult = {
          portal: {
            ...candidatePortal,
            endpointUrl: endpoint,
            lastToken: token,
            stbModel: resolvedModel,
          },
          endpointUrl: endpoint,
          token,
          stbModel: resolvedModel,
          watchdogTimeoutSec,
        };

        if (profileVerified) {
          return result;
        }
        if (!fallbackResult) {
          fallbackResult = result;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        // Stop retrying other STB models on a dead/unreachable endpoint URL.
        if (!endpointResponded && /ENOTFOUND|ECONNREFUSED|timed out|HTTP 404|HTTP 405|Unexpected token/i.test(lastError)) {
          break;
        }
      }
    }
    if (fallbackResult) {
      return fallbackResult;
    }
  }

  throw new Error(`Could not connect to portal: ${lastError}`);
}

export async function getCategories(
  portal: StalkerPortal,
  mediaType: StalkerMediaType
): Promise<{ categories: StalkerCategory[]; portal: StalkerPortal }> {
  const authed = portal.lastToken && portal.endpointUrl
    ? { portal, endpointUrl: portal.endpointUrl, token: portal.lastToken }
    : await authenticatePortal(portal);

  const action = mediaType === 'itv' ? 'get_genres' : 'get_categories';
  const url = `${authed.endpointUrl}?type=${mediaType}&action=${action}&JsHttpRequest=1-xml`;

  let parsed: Record<string, unknown>;
  try {
    parsed = await fetchJsonWithTimeout(url, buildPortalHeaders(authed.portal, authed.token));
  } catch {
    const refreshed = await authenticatePortal(authed.portal);
    parsed = await fetchJsonWithTimeout(
      `${refreshed.endpointUrl}?type=${mediaType}&action=${action}&JsHttpRequest=1-xml`,
      buildPortalHeaders(refreshed.portal, refreshed.token)
    );
    authed.portal = refreshed.portal;
    authed.token = refreshed.token;
    authed.endpointUrl = refreshed.endpointUrl;
  }

  const rawList = Array.isArray(parsed.js) ? parsed.js : [];
  const categories: StalkerCategory[] = [
    {
      id: '*',
      title: mediaType === 'itv' ? 'All Channels' : mediaType === 'vod' ? 'All Movies' : 'All Shows',
      mediaType,
      isAllCategory: true,
    },
  ];

  for (const row of rawList) {
    if (!row || typeof row !== 'object') continue;
    const obj = row as Record<string, unknown>;
    const id = String(obj.id ?? '').trim();
    const title = String(obj.title ?? obj.name ?? '').trim();
    if (!id || !title || id === '*' || title.toLowerCase() === 'all') continue;
    categories.push({
      id,
      title,
      alias: String(obj.alias ?? ''),
      censored: obj.censored === 1 || obj.censored === '1' || obj.censored === true,
      mediaType,
    });
  }

  return { categories, portal: authed.portal };
}

export async function getOrderedList(params: {
  portal: StalkerPortal;
  mediaType: StalkerMediaType;
  categoryId?: string;
  page?: number;
  search?: string;
  movieId?: string;
  seasonId?: string;
}): Promise<{ result: StalkerPageResult; portal: StalkerPortal }> {
  let activePortal = params.portal;
  if (!activePortal.lastToken || !activePortal.endpointUrl) {
    const auth = await authenticatePortal(activePortal);
    activePortal = auth.portal;
  }

  const page = Math.max(1, params.page || 1);
  const category = params.categoryId && params.categoryId !== '*' ? params.categoryId : '*';
  const search = (params.search || '').trim();
  const origin = extractPortalOrigin(activePortal.endpointUrl || activePortal.portalUrl);

  const buildUrl = (endpoint: string) => {
    const qp = new URLSearchParams({
      type: params.mediaType,
      action: 'get_ordered_list',
      p: String(page),
      sortby: params.mediaType === 'itv' ? 'number' : 'added',
      fav: '0',
      hd: '0',
      JsHttpRequest: '1-xml',
    });
    if (params.mediaType === 'itv') {
      qp.set('genre', category);
    } else {
      qp.set('category', category);
    }
    if (search) qp.set('search', search);
    if (params.movieId) qp.set('movie_id', params.movieId);
    if (params.seasonId) qp.set('season_id', params.seasonId);
    return `${endpoint}?${qp.toString()}`;
  };

  let parsed: Record<string, unknown>;
  try {
    parsed = await fetchJsonWithTimeout(
      buildUrl(activePortal.endpointUrl!),
      buildPortalHeaders(activePortal, activePortal.lastToken)
    );
  } catch {
    const refreshed = await authenticatePortal(activePortal);
    activePortal = refreshed.portal;
    parsed = await fetchJsonWithTimeout(
      buildUrl(activePortal.endpointUrl!),
      buildPortalHeaders(activePortal, activePortal.lastToken)
    );
  }

  const jsObj = (parsed.js && typeof parsed.js === 'object' ? parsed.js : {}) as Record<string, unknown>;
  const data = Array.isArray(jsObj.data) ? jsObj.data : [];
  const totalItems = Number(jsObj.total_items || data.length || 0);
  const maxPageItems = Math.max(1, Number(jsObj.max_page_items || data.length || 14));

  const items: StalkerMediaItem[] = [];
  for (const row of data) {
    if (!row || typeof row !== 'object') continue;
    const obj = row as Record<string, unknown>;
    const id = String(obj.id ?? '').trim();
    const name = String(obj.name ?? obj.o_name ?? obj.title ?? 'Untitled').trim();
    const cmd = String(obj.cmd ?? '').trim();
    if (!id && !cmd) continue;

    const isSeriesFlag =
      params.mediaType === 'series' ||
      obj.is_series === 1 ||
      obj.is_series === '1' ||
      obj.is_series === true;

    let kind: StalkerItemKind = 'channel';
    if (params.seasonId) {
      kind = 'episode';
    } else if (params.movieId) {
      kind = obj.is_season === 1 || obj.is_season === true || (!cmd && !obj.series) ? 'folder' : 'episode';
    } else if (params.mediaType === 'vod') {
      kind = isSeriesFlag ? 'show' : 'movie';
    } else if (params.mediaType === 'series') {
      kind = 'show';
    }

    const rawSeries = Array.isArray(obj.series)
      ? obj.series
          .map((n) => Number(n))
          .filter((n) => Number.isFinite(n) && n > 0)
      : [];

    const rawLogo = String(
      obj.logo || obj.screenshot_uri || obj.cover || obj.poster || ''
    ).trim();

    items.push({
      id: id || name,
      portalId: activePortal.id,
      mediaType: params.mediaType,
      kind,
      name,
      number: obj.number ? String(obj.number) : undefined,
      cmd,
      logoUrl: resolveAssetUrl(origin, rawLogo, params.mediaType),
      categoryId: String(obj.tv_genre_id || obj.category_id || category),
      year: obj.year ? String(obj.year) : undefined,
      rating: obj.rating_imdb ? String(obj.rating_imdb) : obj.rating ? String(obj.rating) : undefined,
      description: obj.description ? String(obj.description) : undefined,
      movieId: obj.video_id ? String(obj.video_id) : params.movieId || (kind === 'show' ? id : undefined),
      seasonId: params.seasonId || (kind === 'folder' ? id : undefined),
      seriesNumbers: rawSeries.length ? rawSeries : undefined,
      hasFiles: obj.has_files === 1 || obj.has_files === '1' || obj.has_files === true,
      streamId: String(obj.ch_id || obj.id || ''),
      containerExtension: String(obj.container_extension || '').trim() || undefined,
    });
  }

  const hasMore = page * maxPageItems < totalItems && data.length > 0;

  return {
    result: { items, totalItems, page, hasMore },
    portal: activePortal,
  };
}

export async function createStreamLink(params: {
  portal: StalkerPortal;
  mediaType: StalkerMediaType;
  cmd: string;
  seriesNumber?: number;
  streamId?: string;
  preferM3u8?: boolean;
}): Promise<{ url: string; portal: StalkerPortal }> {
  let activePortal = params.portal;
  if (!activePortal.lastToken || !activePortal.endpointUrl) {
    const auth = await authenticatePortal(activePortal);
    activePortal = auth.portal;
  }

  // If cmd is already a direct playable URL (not a /play/ template and no stalker prefix)
  const rawTrimmed = (params.cmd || '').trim();
  const stripped = cleanCommandPrefix(rawTrimmed);

  const attemptCreateLink = async (p: StalkerPortal): Promise<string> => {
    const qp = new URLSearchParams({
      type: params.mediaType === 'series' ? 'vod' : params.mediaType,
      action: 'create_link',
      cmd: rawTrimmed,
      series: String(params.seriesNumber || 0),
      forced_storage: 'undefined',
      disable_ad: '0',
      download: '0',
      JsHttpRequest: '1-xml',
    });
    if (params.streamId && params.mediaType === 'itv') {
      qp.set('ch_id', params.streamId);
    }

    const url = `${p.endpointUrl}?${qp.toString()}`;
    const parsed = await fetchJsonWithTimeout(url, buildPortalHeaders(p, p.lastToken));
    const jsVal = parsed.js;
    let rawLink = '';
    let playToken = '';

    if (typeof jsVal === 'string') {
      rawLink = jsVal;
    } else if (jsVal && typeof jsVal === 'object') {
      const obj = jsVal as Record<string, unknown>;
      rawLink = String(obj.cmd || obj.url || obj.stream_url || obj.link || '').trim();
      playToken = String(obj.play_token || '').trim();
    }
    if (!rawLink) {
      rawLink = String(parsed.cmd || parsed.url || '').trim();
    }
    if (!playToken) {
      playToken = String(parsed.play_token || '').trim();
    }

    let cleaned = cleanCommandPrefix(rawLink);
    if (!cleaned) {
      throw new Error('Portal returned an empty stream link.');
    }

    if (cleaned.startsWith('/')) {
      const origin = extractPortalOrigin(p.endpointUrl || p.portalUrl);
      cleaned = `${origin}${cleaned}`;
    }

    if (playToken && !cleaned.toLowerCase().includes('play_token=')) {
      cleaned += (cleaned.includes('?') ? '&' : '?') + `play_token=${encodeURIComponent(playToken)}`;
    }

    if (params.mediaType === 'itv') {
      cleaned = repairPlayEndpointUrl(
        cleaned,
        p.macAddress,
        params.streamId || '',
        Boolean(params.preferM3u8)
      );
    }

    return cleaned;
  };

  let resolvedUrl: string;
  try {
    resolvedUrl = await attemptCreateLink(activePortal);
  } catch (firstErr) {
    // Re-authenticate once and retry create_link
    try {
      const refreshed = await authenticatePortal(activePortal);
      activePortal = refreshed.portal;
      resolvedUrl = await attemptCreateLink(activePortal);
    } catch {
      // Fallback: if the command itself was already a valid http(s) URL, use it
      if (/^https?:\/\//i.test(stripped) && !stripped.includes('localhost/ch/')) {
        resolvedUrl = repairPlayEndpointUrl(
          stripped,
          activePortal.macAddress,
          params.streamId || '',
          Boolean(params.preferM3u8)
        );
      } else {
        throw firstErr;
      }
    }
  }

  return { url: resolvedUrl, portal: activePortal };
}

export async function sendWatchdogHeartbeat(portal: StalkerPortal): Promise<void> {
  if (!portal.endpointUrl || !portal.lastToken) return;
  const url = `${portal.endpointUrl}?action=get_events&event_active_id=0&init=0&type=watchdog&cur_play_type=1&JsHttpRequest=1-xml`;
  try {
    await assertSafeExternalUrl(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      await fetch(url, {
        method: 'GET',
        headers: buildPortalHeaders(portal, portal.lastToken),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Watchdog keepalive failures are non-fatal
  }
}
