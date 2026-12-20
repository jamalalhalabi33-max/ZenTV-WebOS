import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { Readable } from 'node:stream';
import type { MatchServer, MatchStatus, MatchStreamResult, SportMatch } from '../src/types.ts';
import { assertSafeExternalUrl } from './stalkerEngine.ts';
import { rewriteM3u8Playlist } from './stalkerhekProxy.ts';

export const MATCHES_BASE_URL = 'https://fabor-tv.to/fabor5/';
export const MATCHES_BASE_ORIGIN = 'https://fabor-tv.to/';
export const MATCHES_BOARD_API_URL = 'https://siretv.net/api/board';
export const MATCHES_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

const DEFAULT_ACTIVE_DOMAINS = [
  'https://jqyjghfms1mu8zcd1.livekooravip.com/',
  'https://912ac5c8a38e08cd2.livekooravip.com/',
  'https://65ddcb63cafd3.livekooravip.com/',
];

const SESSION_TTL_MS = 1000 * 60 * 90; // 90 min match proxy TTL
const FETCH_TIMEOUT_MS = 15_000;

interface MatchProxySession {
  id: string;
  servers: MatchServer[];
  createdAt: number;
  lastUsedAt: number;
}

const matchSessions = new Map<string, MatchProxySession>();
const teamLogoCache = new Map<string, string>();

// Pre-seed canonical crests from ZenTV TeamLogoMatcher
const SEED_LOGOS: Array<[string, string]> = [
  ['arsenal', 'https://siretv.net/uploads/arsenal.png'],
  ['ارسنال', 'https://siretv.net/uploads/arsenal.png'],
  ['أرسنال', 'https://siretv.net/uploads/arsenal.png'],
  ['real madrid', 'https://siretv.net/uploads/real-madrid.png'],
  ['ريال مدريد', 'https://siretv.net/uploads/real-madrid.png'],
  ['barcelona', 'https://siretv.net/uploads/barcelona.png'],
  ['برشلونة', 'https://siretv.net/uploads/barcelona.png'],
  ['liverpool', 'https://siretv.net/uploads/liverpool.png'],
  ['ليفربول', 'https://siretv.net/uploads/liverpool.png'],
  ['manchester city', 'https://siretv.net/uploads/manchester-city.png'],
  ['مانشستر سيتي', 'https://siretv.net/uploads/manchester-city.png'],
  ['manchester united', 'https://siretv.net/uploads/manchester-united.png'],
  ['مانشستر يونايتد', 'https://siretv.net/uploads/manchester-united.png'],
  ['chelsea', 'https://siretv.net/uploads/chelsea.png'],
  ['تشيلسي', 'https://siretv.net/uploads/chelsea.png'],
  ['al hilal', 'https://siretv.net/uploads/al-hilal.png'],
  ['الهلال', 'https://siretv.net/uploads/al-hilal.png'],
  ['al nassr', 'https://siretv.net/uploads/al-nassr.png'],
  ['النصر', 'https://siretv.net/uploads/al-nassr.png'],
  ['al ahly', 'https://siretv.net/uploads/al-ahly.png'],
  ['الاهلي', 'https://siretv.net/uploads/al-ahly.png'],
  ['الأهلي', 'https://siretv.net/uploads/al-ahly.png'],
  ['zamalek', 'https://siretv.net/uploads/zamalek.png'],
  ['الزمالك', 'https://siretv.net/uploads/zamalek.png'],
  ['roma', 'https://siretv.net/uploads/roma.png'],
  ['روما', 'https://siretv.net/uploads/roma.png'],
  ['lazio', 'https://siretv.net/uploads/lazio.png'],
  ['لاتسيو', 'https://siretv.net/uploads/lazio.png'],
];

function normalizeTeamName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/أ/g, 'ا')
    .replace(/إ/g, 'ا')
    .replace(/آ/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

for (const [k, v] of SEED_LOGOS) {
  teamLogoCache.set(normalizeTeamName(k), v);
}

function recordTeamLogos(matches: SportMatch[]) {
  for (const m of matches) {
    if (m.homeName && m.homeLogo) {
      const k = normalizeTeamName(m.homeName);
      if (k) teamLogoCache.set(k, m.homeLogo);
    }
    if (m.awayName && m.awayLogo) {
      const k = normalizeTeamName(m.awayName);
      if (k) teamLogoCache.set(k, m.awayLogo);
    }
  }
}

function findTeamLogo(teamName: string): string | null {
  if (!teamName) return null;
  const norm = normalizeTeamName(teamName);
  if (!norm) return null;
  const direct = teamLogoCache.get(norm);
  if (direct) return direct;
  for (const [k, v] of teamLogoCache.entries()) {
    if (k.length > 3 && norm.length > 3 && (k.includes(norm) || norm.includes(k))) {
      return v;
    }
  }
  return null;
}

function cleanupExpiredMatchSessions() {
  const now = Date.now();
  for (const [id, session] of matchSessions.entries()) {
    if (now - session.lastUsedAt > SESSION_TTL_MS) {
      matchSessions.delete(id);
    }
  }
}

function cleanHtmlText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#039;|&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&#8211;|&ndash;/gi, '-')
    .replace(/&#8217;|&rsquo;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeImageUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (trimmed.startsWith('/')) {
    const origin = trimmed.toLowerCase().startsWith('/uploads/teams/')
      ? 'https://siretv.net'
      : MATCHES_BASE_ORIGIN.replace(/\/+$/, '');
    return origin + trimmed;
  }
  return trimmed;
}

function extractLogoUrl(teamHtml: string): string {
  if (!teamHtml) return '';
  const dataSrc = teamHtml.match(/<img[^>]+?data-src=["']([^"']+)["']/i)?.[1]?.trim() || '';
  const src = teamHtml.match(/<img[^>]+?src=["']([^"']+)["']/i)?.[1]?.trim() || '';
  const fallback =
    teamHtml.match(/<img[^>]+?(?:data-src|src)=["']([^"']+)["']/i)?.[1]?.trim() || '';
  const chosen =
    dataSrc && !dataSrc.toLowerCase().startsWith('data:image/gif')
      ? dataSrc
      : src && !src.toLowerCase().startsWith('data:image/gif')
        ? src
        : fallback;
  return normalizeImageUrl(chosen);
}

export function extractExternalMatchId(url: string): string | null {
  if (!url) return null;
  const q = url.match(/[?&](?:m|match)=(\d+)/);
  if (q?.[1]) return q[1];
  const p = url.match(/\/(\d+)\/?(?:\?.*)?$/);
  if (p?.[1]) return p[1];
  return null;
}

function parseIsoEpochMs(rawIso: string): number {
  const clean = rawIso.trim();
  if (!clean) return 0;
  // Normalize "YYYY-MM-DD HH:mm:ss+01:00" or "YYYY-MM-DD HH:mm+0100" into standard ISO
  let iso = clean.replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/, '$1T$2');
  iso = iso.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function formatLocal24h(epochMs: number): string {
  if (!epochMs) return 'TBD';
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return 'TBD';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatRawTime24Hour(raw: string): string {
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  const m12 = clean.match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/);
  if (m12) {
    let h = Number(m12[1]);
    const min = m12[2];
    const pm = m12[3].toLowerCase() === 'pm';
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${min}`;
  }
  const m24 = clean.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    return `${String(Number(m24[1])).padStart(2, '0')}:${m24[2]}`;
  }
  return clean;
}

function parseAyMatchBlock(block: string, indexFallback: number): SportMatch | null {
  const header = block.match(/<div class="AY_Match([^"]*)"([^>]*)>/);
  const classStr = (header?.[1] || '').toLowerCase();
  const classes = new Set(classStr.trim().split(/\s+/).filter(Boolean));
  const attrStr = header?.[2] || '';

  const idAttr = attrStr.match(/id="([^"]+)"/)?.[1] || '';
  const blockStartAttr = attrStr.match(/data-start="([^"]+)"/)?.[1] || '';

  const tm1Html = block.match(/<div class=['"]MT_Team TM1['"]>([\s\S]*?)<div class=["']MT_Data["']>/)?.[1] || '';
  const homeLogo = extractLogoUrl(tm1Html);
  const homeName = cleanHtmlText(tm1Html.match(/<div class=['"]TM_Name['"]>([\s\S]*?)<\/div>/)?.[1] || '');

  const tm2Html =
    block.match(/<div class=['"]MT_Team TM2['"]>([\s\S]*?)(?:<div class=["']MT_Info["']|<a\s+href=)/)?.[1] || '';
  const awayLogo = extractLogoUrl(tm2Html);
  const awayName = cleanHtmlText(tm2Html.match(/<div class=['"]TM_Name['"]>([\s\S]*?)<\/div>/)?.[1] || '');

  const dataHtml =
    block.match(/<div class=["']MT_Data["']>([\s\S]*?)<div class=['"]MT_Team TM2['"]>/)?.[1] || '';
  const rawStat = cleanHtmlText(dataHtml.match(/<div class=['"]MT_Stat['"]>([\s\S]*?)<\/div>/)?.[1] || '');

  const goals: string[] = [];
  const goalRe = /<span class=["'][^"']*\bRS-goals\b[^"']*["']>([\s\S]*?)<\/span>/g;
  let gm: RegExpExecArray | null;
  while ((gm = goalRe.exec(dataHtml)) !== null) {
    goals.push(cleanHtmlText(gm[1]));
  }
  const homeScore = goals[0] && goals[0] !== '-' ? goals[0] : null;
  const awayScore = goals[1] && goals[1] !== '-' ? goals[1] : null;

  const startIso =
    dataHtml.match(/<span class=['"]MT_Time['"][^>]*data-start=["']([^"']+)["']/)?.[1] ||
    blockStartAttr;
  const rawTimeText = cleanHtmlText(
    dataHtml.match(/<span class=['"]MT_Time['"][^>]*>([\s\S]*?)<\/span>/)?.[1] || ''
  );

  let status: MatchStatus = 'not_started';
  if (
    classes.has('finished') ||
    classes.has('ended') ||
    rawStat.includes('انتهت') ||
    rawStat.toUpperCase() === 'FT' ||
    rawStat.includes('ملغاة')
  ) {
    status = 'finished';
  } else if (
    classes.has('live') ||
    classes.has('started') ||
    classes.has('match-break') ||
    rawStat.includes('مباشر') ||
    rawStat.includes('جاري') ||
    rawStat.includes('الشوط')
  ) {
    status = 'live';
  } else if (
    classes.has('not-started') ||
    classes.has('not_started') ||
    rawStat.includes('لم تبدأ')
  ) {
    status = 'not_started';
  } else if (
    classes.has('comming-soon') ||
    classes.has('coming-soon') ||
    rawStat.includes('قريباً') ||
    rawStat.includes('قريبا')
  ) {
    status = 'coming_soon';
  }

  const hrefMatch = block.match(/<a\s+href=["']([^"']+)["']([^>]*)>\s*<div class=['"]MT_Mask['"]>/);
  let watchUrl = (hrefMatch?.[1] || '').trim();
  const titleAttr = cleanHtmlText(hrefMatch?.[2]?.match(/title=["']([^"']+)["']/i)?.[1] || '');
  if (watchUrl && !/^https?:\/\//i.test(watchUrl)) {
    watchUrl = `${MATCHES_BASE_ORIGIN.replace(/\/+$/, '')}/${watchUrl.replace(/^\/+/, '')}`;
  }

  if (!watchUrl || (!homeLogo && !awayLogo && !homeName)) {
    return null;
  }

  const externalId = extractExternalMatchId(watchUrl) || '';
  const stableId = idAttr || externalId || `match_${indexFallback}_${hashString(watchUrl)}`;
  const startEpochMs = parseIsoEpochMs(startIso);
  const localTime = startEpochMs > 0 ? formatLocal24h(startEpochMs) : formatRawTime24Hour(rawTimeText) || 'TBD';

  // Extract optional league label from title attribute ("... – الدوري الإسباني")
  let leagueName = '';
  const dashIdx = titleAttr.lastIndexOf(' - ');
  if (dashIdx >= 0) {
    leagueName = titleAttr.slice(dashIdx + 3).trim();
  }

  return {
    id: stableId,
    externalMatchId: externalId,
    homeName,
    awayName,
    homeLogo: homeLogo || findTeamLogo(homeName) || '',
    awayLogo: awayLogo || findTeamLogo(awayName) || '',
    homeScore,
    awayScore,
    rawTimeText,
    startEpochMs,
    localTimeText: localTime,
    status,
    watchUrl,
    leagueName,
  };
}

function hashString(s: string): string {
  return crypto.createHash('md5').update(s).digest('hex').slice(0, 8);
}

function parseSireTvMatches(html: string): SportMatch[] {
  const matches: SportMatch[] = [];
  const seen = new Set<string>();

  const parseCard = (
    cardClassRaw: string,
    cardAttrs: string,
    cardBody: string,
    leagueName: string,
    idx: number
  ): SportMatch | null => {
    const classes = new Set(cardClassRaw.toLowerCase().trim().split(/\s+/).filter(Boolean));
    let watchUrl = (cardAttrs.match(/href=["']([^"']+)["']/)?.[1] || '').trim();
    if (watchUrl && !/^https?:\/\//i.test(watchUrl)) {
      watchUrl = `https://siretv.net/${watchUrl.replace(/^\/+/, '')}`;
    }
    const mid = (cardAttrs.match(/data-mid=["']([^"']+)["']/)?.[1] || '').trim();

    const homeBlock = cardBody.match(/<div\s+class="side\s+home"[^>]*>([\s\S]*?)<\/div>/)?.[1] || '';
    const homeLogo = extractLogoUrl(homeBlock);
    const homeName = cleanHtmlText(homeBlock.match(/<span\s+class="tname"[^>]*>([\s\S]*?)<\/span>/)?.[1] || '');

    const awayBlock = cardBody.match(/<div\s+class="side\s+away"[^>]*>([\s\S]*?)<\/div>/)?.[1] || '';
    const awayLogo = extractLogoUrl(awayBlock);
    const awayName = cleanHtmlText(awayBlock.match(/<span\s+class="tname"[^>]*>([\s\S]*?)<\/span>/)?.[1] || '');

    if (!homeName && !awayName) return null;

    const kickMatch = cardBody.match(/<b\s+class="kick"[^>]*data-kickoff=["']([^"']+)["'][^>]*>([\s\S]*?)<\/b>/);
    const kickoffIso = (kickMatch?.[1] || '').trim();
    const rawKickText = cleanHtmlText(kickMatch?.[2] || '');

    const scoreRaw = cleanHtmlText(
      cardBody.match(/<(?:b|span)\s+class="score"[^>]*>([\s\S]*?)<\/(?:b|span)>/)?.[1] || ''
    );
    const scorePair = scoreRaw.match(/(\d+)\s*[-–:]\s*(\d+)/);

    const pillMatch = cardBody.match(/<span\s+class="pill([^"]*)"[^>]*>([\s\S]*?)<\/span>/);
    const pillClass = (pillMatch?.[1] || '').toLowerCase();
    const pillText = cleanHtmlText(pillMatch?.[2] || '');

    let status: MatchStatus = 'not_started';
    if (
      classes.has('live') ||
      pillClass.includes('live') ||
      pillText.includes('مباشر') ||
      pillText.includes('جاري') ||
      pillText.includes('الشوط') ||
      pillText.includes("'")
    ) {
      status = 'live';
    } else if (
      classes.has('ended') ||
      pillClass.includes('ended') ||
      pillText.includes('انتهت') ||
      pillText.toUpperCase() === 'FT' ||
      pillText.includes('ملغاة')
    ) {
      status = 'finished';
    } else if (classes.has('off') || pillClass.includes('off')) {
      status = 'coming_soon';
    }

    const channelLabel = cleanHtmlText(
      cardBody.match(/<span\s+class="mi\s+ch"[^>]*>([\s\S]*?)<\/span>/)?.[1] || ''
    );
    const startEpochMs = parseIsoEpochMs(kickoffIso);
    const localTime = startEpochMs > 0 ? formatLocal24h(startEpochMs) : formatRawTime24Hour(rawKickText) || 'TBD';
    const urlMatchId = extractExternalMatchId(watchUrl) || '';
    const externalId = urlMatchId || mid;
    const stableId = mid || externalId || `sire_${idx}_${hashString(watchUrl)}`;

    return {
      id: stableId,
      externalMatchId: externalId,
      homeName,
      awayName,
      homeLogo: homeLogo || findTeamLogo(homeName) || '',
      awayLogo: awayLogo || findTeamLogo(awayName) || '',
      homeScore: scorePair?.[1] || null,
      awayScore: scorePair?.[2] || null,
      rawTimeText: rawKickText || pillText,
      startEpochMs,
      localTimeText: localTime,
      status,
      watchUrl: watchUrl || MATCHES_BASE_URL,
      channelLabel,
      leagueName,
    };
  };

  const sectionRe = /<section\s+class="comp(?:\s+[^"]*)?"[^>]*>([\s\S]*?)<\/section>/g;
  let sec: RegExpExecArray | null;
  let idx = 0;
  while ((sec = sectionRe.exec(html)) !== null) {
    const body = sec[1];
    const leagueName = cleanHtmlText(
      body.match(/<h2\s+class="comp-head"[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/)?.[1] || ''
    );
    const cardRe = /<a\s+class="card([^"]*)"([^>]*)>([\s\S]*?)<\/a>/g;
    let card: RegExpExecArray | null;
    while ((card = cardRe.exec(body)) !== null) {
      const m = parseCard(card[1], card[2], card[3], leagueName, idx++);
      if (m && !seen.has(m.id)) {
        seen.add(m.id);
        matches.push(m);
      }
    }
  }

  if (matches.length === 0) {
    const cardRe = /<a\s+class="card([^"]*)"([^>]*)>([\s\S]*?)<\/a>/g;
    let card: RegExpExecArray | null;
    while ((card = cardRe.exec(html)) !== null) {
      const m = parseCard(card[1], card[2], card[3], '', idx++);
      if (m && !seen.has(m.id)) {
        seen.add(m.id);
        matches.push(m);
      }
    }
  }

  return matches;
}

export function parseTodayMatches(html: string): SportMatch[] {
  if (!html || !html.trim()) return [];

  const parts = html.split('<div class="AY_Match');
  if (parts.length > 1) {
    const matches: SportMatch[] = [];
    const seen = new Set<string>();
    for (let i = 1; i < parts.length; i++) {
      const block = '<div class="AY_Match' + parts[i].split('<div class="AYa')[0];
      const match = parseAyMatchBlock(block, i);
      if (match && !seen.has(match.id)) {
        seen.add(match.id);
        matches.push(match);
      }
    }
    if (matches.length > 0) return matches;
  }

  if (html.includes('class="card ') || html.includes('data-kickoff=') || html.includes('data-mid=')) {
    return parseSireTvMatches(html);
  }
  return [];
}

async function fetchPageWithSafeRedirects(
  targetUrl: string,
  referer: string,
  timeoutMs = FETCH_TIMEOUT_MS,
  maxRedirects = 5
): Promise<{ finalUrl: string; body: string }> {
  let currentUrl = targetUrl;
  let currentReferer = referer;

  for (let i = 0; i <= maxRedirects; i++) {
    await assertSafeExternalUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: globalThis.Response;
    try {
      res = await fetch(currentUrl, {
        method: 'GET',
        headers: {
          'User-Agent': MATCHES_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8',
          Referer: currentReferer,
          'Cache-Control': 'no-cache',
        },
        redirect: 'manual',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return { finalUrl: currentUrl, body: await res.text() };
      const nextUrl = new URL(loc, currentUrl).toString();
      await assertSafeExternalUrl(nextUrl);
      currentReferer = currentUrl;
      currentUrl = nextUrl;
      continue;
    }

    if (!res.ok) {
      throw new Error(`Match source returned HTTP ${res.status}`);
    }
    return { finalUrl: currentUrl, body: await res.text() };
  }

  throw new Error('Too many redirects while loading match page');
}

export async function fetchTodayMatches(): Promise<{ matches: SportMatch[]; fetchedAt: number }> {
  const { body } = await fetchPageWithSafeRedirects(MATCHES_BASE_URL, MATCHES_BASE_ORIGIN);
  const matches = parseTodayMatches(body);
  recordTeamLogos(matches);
  return { matches, fetchedAt: Date.now() };
}

function xorDecodeBase64(b64: string, key: string): string {
  const raw = Buffer.from(b64, 'base64');
  const out = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw[i] ^ key.charCodeAt(i % key.length);
  }
  return out.toString('utf8');
}

function md5Hex(input: string): string {
  return crypto.createHash('md5').update(input, 'utf8').digest('hex');
}

function randomHex(length: number): string {
  return crypto.randomBytes(Math.ceil(length / 2)).toString('hex').slice(0, length);
}

function randomNonce(length: number): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

function signDirectKoooraUrlIfNeeded(
  rawUrl: string,
  sid: string,
  nonce: string,
  ts: number,
  secret: string
): string {
  if (/cloudfront\.net/i.test(rawUrl) && rawUrl.includes('/kooora/')) {
    const cleanUrl = rawUrl.split('?')[0];
    try {
      const parsed = new URL(cleanUrl);
      let tokenPath = parsed.pathname
        .split('/')
        .filter(Boolean)
        .join('/');
      if (/\.m3u8$/i.test(tokenPath)) tokenPath = tokenPath.slice(0, -5);
      const token = md5Hex(tokenPath + sid + secret);
      return `${cleanUrl}?ts=${ts}&nonce=${nonce}&token=${token}&sid=${sid}`;
    } catch {
      return rawUrl;
    }
  }
  return rawUrl;
}

function buildCandidateStreamUrls(
  rawPath: string,
  secret: string,
  activeDomains: string[],
  cfDomains: string[],
  cfPools: Record<string, string[]>
): string[] {
  const sid = randomHex(32);
  const nonce = randomNonce(10);
  const ts = Math.floor(Date.now() / 1000);
  const path = rawPath.replace(/^\/+/, '');

  const cfwMatch = path.match(/^(cfw\d+)\/(.+)$/);
  if (cfwMatch) {
    const poolBases = cfPools[cfwMatch[1]];
    const suffix = cfwMatch[2].replace(/^\/+/, '');
    if (poolBases && poolBases.length > 0) {
      const shuffled = [...poolBases];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      return shuffled.map((base) =>
        signDirectKoooraUrlIfNeeded(`${base.replace(/\/+$/, '')}/kooora/${suffix}`, sid, nonce, ts, secret)
      );
    }
  }

  if (/^https?:\/\//i.test(path)) {
    return [signDirectKoooraUrlIfNeeded(path, sid, nonce, ts, secret)];
  }

  let stripped = path;
  if (stripped.startsWith('kooora/')) stripped = stripped.slice(7);
  if (stripped.startsWith('lc/')) stripped = 'loco/' + stripped.slice(3);
  let useCf = false;
  let rewritten = path;

  if (stripped.startsWith('nmx/')) rewritten = `kooora/${stripped.slice(4)}_nmx`;
  else if (stripped.startsWith('adx/')) rewritten = `kooora/${stripped.slice(4)}_adx`;
  else if (stripped.startsWith('tvv/')) rewritten = `kooora/${stripped.slice(4)}_tvv`;
  else if (stripped.startsWith('ttd/')) rewritten = `kooora/${stripped.slice(4)}_ttd`;
  else if (stripped.startsWith('am/')) rewritten = `kooora/${stripped.slice(3)}_hlv`;
  else if (stripped.startsWith('tw/')) rewritten = `kooora/${stripped.slice(3)}_hlv`;
  else if (stripped.startsWith('mx/')) rewritten = `kooora/${stripped.slice(3)}_mux`;
  else if (stripped.startsWith('bg/')) rewritten = `kooora/${stripped.slice(3)}_bg`;
  else if (stripped.startsWith('kc/')) rewritten = `kooora/${stripped.slice(3)}_kc`;
  else if (stripped.startsWith('loco/')) rewritten = `kooora/${stripped.slice(5)}_loco`;
  else if (stripped.startsWith('sc/')) rewritten = `kooora/${stripped.slice(3)}_sc`;
  else if (stripped.startsWith('cf/')) {
    useCf = true;
    rewritten = `kooora/${stripped.slice(3)}`;
  }

  rewritten = rewritten.replace(/^\/+/, '').replace(/\.m3u8$/i, '');
  if (rewritten.startsWith('snrt/')) {
    return activeDomains.map((dom) => `${dom}${rewritten}`);
  }

  const tokenPath = rewritten.startsWith('kooora/') ? rewritten : `kooora/${rewritten}`;
  const token = md5Hex(tokenPath + sid + secret);
  const domains = useCf && cfDomains.length > 0 ? [...cfDomains, ...activeDomains] : activeDomains;
  return domains.map((dom) => `${dom}${rewritten}?ts=${ts}&nonce=${nonce}&token=${token}&sid=${sid}`);
}

export function extractServersFromPlayerHtml(
  html: string,
  playerReferer: string,
  playerOrigin: string
): MatchServer[] {
  const obfMatch = html.match(/var\s+_0x\s*=\s*["']([^"']+)["']/);
  const secretMatch = html.match(/var\s+_e\s*=\s*["']([^"']+)["']/);
  if (!obfMatch || !secretMatch) return [];

  const key = html.match(/var\s+k\s*=\s*["']([^"']+)["']/)?.[1] || 'k9f2m7x1';
  const configJsonStr = xorDecodeBase64(obfMatch[1], key);
  const secret = Buffer.from(secretMatch[1], 'base64').toString('utf8');
  const config = JSON.parse(configJsonStr) as {
    activeDomains?: string[];
    cfDomains?: string[];
    cfPools?: Record<string, string[]>;
    tabs?: Array<{ name?: string; path?: string; mobile_path?: string }>;
  };

  const activeDomains = (config.activeDomains || [])
    .map((d) => String(d || '').trim())
    .filter(Boolean)
    .map(ensureTrailingSlash);
  if (activeDomains.length === 0) activeDomains.push(...DEFAULT_ACTIVE_DOMAINS);

  const cfDomains = (config.cfDomains || [])
    .map((d) => String(d || '').trim())
    .filter(Boolean)
    .map(ensureTrailingSlash);

  const cfPools: Record<string, string[]> = {};
  if (config.cfPools && typeof config.cfPools === 'object') {
    for (const [k, arr] of Object.entries(config.cfPools)) {
      if (Array.isArray(arr)) {
        const list = arr.map((d) => String(d || '').trim().replace(/\/+$/, '')).filter(Boolean);
        if (list.length > 0) cfPools[k] = list;
      }
    }
  }

  const tabs = Array.isArray(config.tabs) ? config.tabs : [];
  const servers: MatchServer[] = [];

  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    if (!tab) continue;
    const rawName = String(tab.name || `Server ${i + 1}`)
      .replace(/\[flag:[^\]]+\]/g, '')
      .trim() || `Server ${i + 1}`;
    const rawPath = String(tab.mobile_path || tab.path || '').trim();
    if (!rawPath) continue;

    const urls = buildCandidateStreamUrls(rawPath, secret, activeDomains, cfDomains, cfPools);
    if (urls.length === 0) continue;
    const first = urls[0];
    const isHls = first.includes('/kooora/') || /\.m3u8/i.test(first) || !/\.mp4/i.test(first);
    servers.push({
      name: rawName,
      streamUrl: first,
      fallbackUrls: urls.slice(1),
      referer: playerReferer,
      origin: playerOrigin,
      isHls,
    });
  }

  return servers;
}

function buildWrapperRedirectUrl(
  watchUrl: string,
  watchHtml: string,
  externalMatchId: string | null
): string | null {
  if (watchHtml.includes('__playerSrc')) return null;
  const playerHost = watchHtml.match(/var\s+PLAYER_HOST\s*=\s*['"]([^'"]+)['"]/)?.[1];
  if (!playerHost) return null;

  const pidFromHtml = watchHtml.match(/var\s+pid\s*=\s*['"]([^'"]+)['"]/)?.[1] || '87351';
  const pidFromUrl = watchUrl.match(/[?&]p=([A-Za-z0-9]{1,32})/)?.[1];
  const pid = pidFromUrl || pidFromHtml;
  const m = externalMatchId || extractExternalMatchId(watchUrl);
  if (!m) return null;

  const pathPrefix =
    watchHtml.match(/location\.replace\(\s*['"]https?:\/\/['"]\s*\+\s*PLAYER_HOST\s*\+\s*['"]([^'"]+)['"]/)?.[1] ||
    '/hard/2908c7d4425d';
  const pathMid =
    watchHtml.match(/\+\s*pid\s*\+\s*['"]([^'"]+)['"]\s*(?:\+\s*encodeURIComponent|\))/)?.[1] ||
    '.html?match=';

  return `https://${playerHost}${pathPrefix}${pid}${pathMid}${encodeURIComponent(m)}`;
}

function extractRelativeRedirectUrl(currentUrl: string, html: string): string | null {
  if (!currentUrl || !html) return null;
  const jsMatch = html.match(
    /(?:window\.)?location(?:\.(?:replace|assign)\(\s*|\.href\s*=\s*)['"]([^'"]+)['"](?:\s*\+\s*location\.search)?(?:\s*\+\s*location\.hash)?\s*\)?/i
  );
  const rawTarget =
    jsMatch?.[1]?.trim() ||
    html.match(/<meta[^>]+http-equiv=["']refresh["'][^>]+content=["']\s*\d+\s*;\s*url=([^"']+)["']/i)?.[1]?.trim();
  if (!rawTarget || /^javascript:/i.test(rawTarget)) return null;
  try {
    const base = new URL(currentUrl);
    const resolved = new URL(rawTarget, base);
    if (
      jsMatch &&
      /location\.search/i.test(jsMatch[0]) &&
      !resolved.search &&
      base.search
    ) {
      resolved.search = base.search;
    }
    const out = resolved.toString();
    return /^https?:\/\//i.test(out) ? out : null;
  } catch {
    return null;
  }
}

function resolveAgainstBase(rawUrl: string, baseUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || /^(about:|javascript:|data:)/i.test(trimmed)) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (!baseUrl) return null;
  try {
    const base = new URL(baseUrl);
    if (trimmed.startsWith('//')) return `${base.protocol}${trimmed}`;
    const out = new URL(trimmed, base).toString();
    return /^https?:\/\//i.test(out) ? out : null;
  } catch {
    return null;
  }
}

function extractPlayerSrc(html: string, externalMatchId: string | null, baseUrl: string): string | null {
  const concatMatch = html.match(
    /__playerSrc\s*=\s*['"]([^'"]+)['"]\s*\+\s*encodeURIComponent\([^)]+\)\s*\+\s*['"]([^'"]+)['"]/
  );
  if (concatMatch && externalMatchId) {
    const resolved = resolveAgainstBase(
      concatMatch[1] + encodeURIComponent(externalMatchId) + concatMatch[2],
      baseUrl
    );
    if (resolved) return resolved;
  }
  const direct = html.match(/__playerSrc\s*=\s*['"](https?:\/\/[^'"]+)['"]/);
  if (direct?.[1]) return direct[1];

  const iframeRe = /<iframe[^>]+src=["']([^"']+)["']/gi;
  let firstValid: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = iframeRe.exec(html)) !== null) {
    const src = resolveAgainstBase(m[1], baseUrl);
    if (!src) continue;
    const lower = src.toLowerCase();
    if (
      lower.includes('googlesyndication') ||
      lower.includes('doubleclick') ||
      lower.includes('facebook.com/plugins') ||
      lower.includes('googletagmanager')
    ) {
      continue;
    }
    if (!firstValid) firstValid = src;
    if (
      lower.includes('player') ||
      lower.includes('siiir') ||
      lower.includes('siretv') ||
      lower.includes('sirl') ||
      lower.includes('embed') ||
      lower.includes('?match=') ||
      lower.includes('?m=')
    ) {
      return src;
    }
  }
  return firstValid;
}

function shouldLoadDirectlyInEmbedView(playerSrc: string): boolean {
  const lower = playerSrc.toLowerCase();
  return lower.includes('siiir.online') || lower.includes('playerv5') || lower.includes('playervv5');
}

function extractOriginAndReferer(targetUrl: string): { origin: string; referer: string } {
  try {
    const u = new URL(targetUrl);
    const origin = `${u.protocol}//${u.host}`;
    return { origin, referer: `${origin}/` };
  } catch {
    return { origin: MATCHES_BASE_ORIGIN.replace(/\/+$/, ''), referer: MATCHES_BASE_ORIGIN };
  }
}

export async function resolveMatchStreams(params: {
  watchUrl: string;
  externalMatchId?: string;
  matchCardId?: string;
}): Promise<MatchStreamResult> {
  cleanupExpiredMatchSessions();

  const rawWatchUrl = String(params.watchUrl || '').trim();
  if (!rawWatchUrl) {
    return { servers: [], watchUrl: '', errorMessage: 'Match stream unavailable.' };
  }

  let effectiveWatchUrl = /^https?:\/\//i.test(rawWatchUrl)
    ? rawWatchUrl
    : `${MATCHES_BASE_ORIGIN.replace(/\/+$/, '')}/${rawWatchUrl.replace(/^\/+/, '')}`;

  await assertSafeExternalUrl(effectiveWatchUrl);

  const matchId = params.externalMatchId?.trim() || extractExternalMatchId(effectiveWatchUrl);
  const matchCardId = params.matchCardId?.trim() || '';

  try {
    // Re-check live fabor5 listing if cached card points at pre-kickoff wrapper
    if (matchCardId && effectiveWatchUrl.toLowerCase().includes('fabor-tv.to/matches/')) {
      try {
        const board = await fetchPageWithSafeRedirects(MATCHES_BASE_URL, MATCHES_BASE_ORIGIN, 8000);
        const fresh = parseTodayMatches(board.body).find((m) => m.id === matchCardId);
        if (fresh?.watchUrl && !fresh.watchUrl.toLowerCase().includes('fabor-tv.to/matches/')) {
          effectiveWatchUrl = fresh.watchUrl;
        }
      } catch {
        // Proceed with original watchUrl
      }
    }

    // Legacy siretv.net /api/board live href check
    if (matchId && /^\d+$/.test(matchId) && effectiveWatchUrl.toLowerCase().includes('siretv.net/matches/')) {
      try {
        const boardPage = await fetchPageWithSafeRedirects(
          `${MATCHES_BOARD_API_URL}?d=${Date.now()}`,
          MATCHES_BASE_URL,
          8000
        );
        const json = JSON.parse(boardPage.body) as {
          rows?: Record<string, { stream?: unknown; href?: string }>;
        };
        const row = json.rows?.[matchId];
        const streamable =
          row && (row.stream === true || row.stream === 1 || row.stream === '1' || row.stream === 'true');
        if (streamable && row?.href) {
          effectiveWatchUrl = /^https?:\/\//i.test(row.href)
            ? row.href
            : `https://siretv.net/${row.href.replace(/^\/+/, '')}`;
        }
      } catch {
        // Non-fatal
      }
    }

    const firstReferer = effectiveWatchUrl.toLowerCase().includes('siretv.net')
      ? 'https://siretv.net/'
      : MATCHES_BASE_URL;
    const hop1 = await fetchPageWithSafeRedirects(effectiveWatchUrl, firstReferer);
    const resolvedMatchId =
      extractExternalMatchId(hop1.finalUrl) || extractExternalMatchId(effectiveWatchUrl) || matchId;

    let wrapperUrl = buildWrapperRedirectUrl(hop1.finalUrl, hop1.body, resolvedMatchId) || hop1.finalUrl;
    let wrapperHtml = hop1.body;
    if (wrapperUrl !== hop1.finalUrl) {
      const hop2 = await fetchPageWithSafeRedirects(wrapperUrl, hop1.finalUrl);
      wrapperUrl = hop2.finalUrl;
      wrapperHtml = hop2.body;
    }

    const obf0xRe = /var\s+_0x\s*=\s*["']([^"']+)["']/;
    const obfSecretRe = /var\s+_e\s*=\s*["']([^"']+)["']/;
    const directM3u8Re = /(https?:\/\/[^\s"'<>\\]+\.m3u8(?:\?[^\s"'<>\\]*)?)/i;

    let redirectHops = 0;
    while (
      redirectHops < 3 &&
      !wrapperHtml.includes('__playerSrc') &&
      !obf0xRe.test(wrapperHtml) &&
      !directM3u8Re.test(wrapperHtml) &&
      !extractPlayerSrc(wrapperHtml, resolvedMatchId, wrapperUrl)
    ) {
      const nextUrl =
        buildWrapperRedirectUrl(wrapperUrl, wrapperHtml, resolvedMatchId) ||
        extractRelativeRedirectUrl(wrapperUrl, wrapperHtml);
      if (!nextUrl || nextUrl === wrapperUrl) break;
      const nextPage = await fetchPageWithSafeRedirects(nextUrl, wrapperUrl);
      if (nextPage.finalUrl === wrapperUrl) break;
      wrapperUrl = nextPage.finalUrl;
      wrapperHtml = nextPage.body;
      redirectHops++;
    }

    let servers: MatchServer[] = [];
    let embedUrl: string | null = null;
    let embedReferer: string | null = null;

    if (obf0xRe.test(wrapperHtml) && obfSecretRe.test(wrapperHtml)) {
      const { origin, referer } = extractOriginAndReferer(wrapperUrl);
      servers = extractServersFromPlayerHtml(wrapperHtml, referer, origin);
    }

    if (servers.length === 0) {
      const playerSrc = extractPlayerSrc(wrapperHtml, resolvedMatchId, wrapperUrl);
      if (!playerSrc) {
        const directM3u8 = wrapperHtml.match(directM3u8Re)?.[1];
        if (directM3u8) {
          const { origin, referer } = extractOriginAndReferer(wrapperUrl);
          servers = [
            {
              name: 'Server 1',
              streamUrl: directM3u8,
              fallbackUrls: [],
              referer,
              origin,
              isHls: true,
            },
          ];
        } else {
          const upcoming =
            wrapperHtml.includes('لم تبدأ بعد') ||
            wrapperHtml.includes('not-started') ||
            wrapperHtml.includes('class="cta-off"');
          return {
            servers: [],
            watchUrl: effectiveWatchUrl,
            errorMessage: upcoming ? 'Match not started yet.' : 'No live stream available.',
          };
        }
      } else if (shouldLoadDirectlyInEmbedView(playerSrc)) {
        return {
          servers: [],
          watchUrl: effectiveWatchUrl,
          embedUrl: playerSrc,
          embedReferer: wrapperUrl,
        };
      } else {
        const playerPage = await fetchPageWithSafeRedirects(playerSrc, wrapperUrl);
        embedUrl = playerPage.finalUrl;
        embedReferer = wrapperUrl;
        const { origin, referer } = extractOriginAndReferer(playerPage.finalUrl);
        servers = extractServersFromPlayerHtml(playerPage.body, referer, origin);
        if (servers.length === 0) {
          const directM3u8 = playerPage.body.match(directM3u8Re)?.[1];
          if (directM3u8) {
            servers = [
              {
                name: 'Server 1',
                streamUrl: directM3u8,
                fallbackUrls: [],
                referer,
                origin,
                isHls: true,
              },
            ];
          }
        }
      }
    }

    if (servers.length === 0) {
      return {
        servers: [],
        watchUrl: effectiveWatchUrl,
        embedUrl,
        embedReferer,
        errorMessage: embedUrl ? null : 'No live stream available.',
      };
    }

    const sessionId = crypto.randomBytes(12).toString('hex');
    const proxiedServers: MatchServer[] = servers.map((srv, idx) => ({
      ...srv,
      playUrl: `/api/matches/proxy/${sessionId}/${idx}/index.m3u8`,
    }));

    matchSessions.set(sessionId, {
      id: sessionId,
      servers: proxiedServers,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
    });

    return {
      sessionId,
      servers: proxiedServers,
      watchUrl: effectiveWatchUrl,
      embedUrl,
      embedReferer,
    };
  } catch (err) {
    return {
      servers: [],
      watchUrl: effectiveWatchUrl,
      errorMessage: err instanceof Error ? err.message : 'Unable to resolve live servers.',
    };
  }
}

export function destroyMatchSession(sessionId: string): boolean {
  return matchSessions.delete(sessionId);
}

function getMatchBasePrefix(req: Request, sessionId: string, serverIdx: number): { sub: string; seg: string } {
  const proto =
    (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.get('host');
  const origin = `${proto}://${host}`;
  return {
    sub: `${origin}/api/matches/proxy/${sessionId}/${serverIdx}/sub?url=`,
    seg: `${origin}/api/matches/proxy/${sessionId}/${serverIdx}/seg?url=`,
  };
}

async function fetchMatchMedia(
  targetUrl: string,
  srv: MatchServer,
  extraHeaders: Record<string, string> = {},
  timeoutMs = 20_000,
  maxRedirects = 5
): Promise<{ response: globalThis.Response; finalUrl: string }> {
  let currentUrl = targetUrl;
  for (let i = 0; i <= maxRedirects; i++) {
    await assertSafeExternalUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: globalThis.Response;
    try {
      res = await fetch(currentUrl, {
        method: 'GET',
        headers: {
          'User-Agent': MATCHES_USER_AGENT,
          Referer: srv.referer,
          Origin: srv.origin,
          Accept: '*/*',
          'Accept-Encoding': 'identity',
          ...extraHeaders,
        },
        redirect: 'manual',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return { response: res, finalUrl: currentUrl };
      const nextUrl = new URL(loc, currentUrl).toString();
      await assertSafeExternalUrl(nextUrl);
      currentUrl = nextUrl;
      continue;
    }

    return { response: res, finalUrl: currentUrl };
  }
  throw new Error('Too many redirects while loading match stream.');
}

function isValidM3u8Text(text: string): boolean {
  const cleaned = text.replace(/^\uFEFF/, '').trimStart();
  return /^#EXTM3U/i.test(cleaned) || /#EXT-X-TARGETDURATION|#EXT-X-STREAM-INF|#EXTINF:/i.test(cleaned);
}

export async function handleMatchIndexPlaylist(req: Request, res: Response): Promise<void> {
  const sessionId = String(req.params.sessionId || '');
  const serverIdx = Number(req.params.serverIdx || 0);
  const urlIdx = Number(req.query.u ?? -1);
  const session = matchSessions.get(sessionId);
  const srv = session?.servers[serverIdx];
  if (!session || !srv) {
    res.status(404).send('Match session expired');
    return;
  }

  const allUrls = [srv.streamUrl, ...srv.fallbackUrls];
  const candidates =
    urlIdx >= 0 && urlIdx < allUrls.length
      ? [allUrls[urlIdx], ...allUrls.filter((_, i) => i !== urlIdx)]
      : allUrls;

  let lastStatus = 502;
  for (const candidateUrl of candidates) {
    try {
      const { response, finalUrl } = await fetchMatchMedia(candidateUrl, srv, {}, 12_000);
      lastStatus = response.status;
      if (!response.ok) continue;
      const text = await response.text();
      if (!isValidM3u8Text(text)) continue;

      session.lastUsedAt = Date.now();
      const { sub, seg } = getMatchBasePrefix(req, sessionId, serverIdx);
      const rewritten = rewriteM3u8Playlist(text, finalUrl, sub, seg);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.status(200).send(rewritten);
      return;
    } catch {
      // Try next CDN mirror
    }
  }

  res.status(lastStatus >= 400 ? lastStatus : 502).send('Match server unavailable');
}

export async function handleMatchSubPlaylist(req: Request, res: Response): Promise<void> {
  const sessionId = String(req.params.sessionId || '');
  const serverIdx = Number(req.params.serverIdx || 0);
  const session = matchSessions.get(sessionId);
  const srv = session?.servers[serverIdx];
  if (!session || !srv) {
    res.status(404).send('Match session expired');
    return;
  }
  const targetUrl = String(req.query.url || '');
  if (!targetUrl) {
    res.status(400).send('Missing url');
    return;
  }
  try {
    const { response, finalUrl } = await fetchMatchMedia(targetUrl, srv, {}, 15_000);
    if (!response.ok) {
      res.status(response.status).send('Upstream sub-playlist error');
      return;
    }
    const text = await response.text();
    if (!isValidM3u8Text(text)) {
      res.status(502).send('Invalid sub-playlist');
      return;
    }
    session.lastUsedAt = Date.now();
    const { sub, seg } = getMatchBasePrefix(req, sessionId, serverIdx);
    const rewritten = rewriteM3u8Playlist(text, finalUrl, sub, seg);
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.status(200).send(rewritten);
  } catch (err) {
    res.status(502).send(err instanceof Error ? err.message : 'Match sub-playlist error');
  }
}

export async function handleMatchSegmentProxy(req: Request, res: Response): Promise<void> {
  const sessionId = String(req.params.sessionId || '');
  const serverIdx = Number(req.params.serverIdx || 0);
  const session = matchSessions.get(sessionId);
  const srv = session?.servers[serverIdx];
  if (!session || !srv) {
    res.status(404).send('Match session expired');
    return;
  }
  const targetUrl = String(req.query.url || '');
  if (!targetUrl) {
    res.status(400).send('Missing url');
    return;
  }
  const extra: Record<string, string> = {};
  if (req.headers.range) extra.Range = String(req.headers.range);

  try {
    const { response } = await fetchMatchMedia(targetUrl, srv, extra, 25_000);
    if (!response.ok || !response.body) {
      res.status(response.status || 502).send('Upstream segment error');
      return;
    }
    session.lastUsedAt = Date.now();
    res.status(response.status);
    res.setHeader('Access-Control-Allow-Origin', '*');
    const ct = response.headers.get('content-type');
    if (ct) res.setHeader('Content-Type', ct);
    const cl = response.headers.get('content-length');
    if (cl) res.setHeader('Content-Length', cl);
    const cr = response.headers.get('content-range');
    if (cr) res.setHeader('Content-Range', cr);

    const nodeStream = Readable.fromWeb(response.body as unknown as import('stream/web').ReadableStream);
    nodeStream.on('error', () => {
      if (!res.headersSent) res.status(502).end();
      else res.destroy();
    });
    res.on('close', () => {
      if (!res.writableEnded) nodeStream.destroy();
    });
    nodeStream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).send(err instanceof Error ? err.message : 'Match segment error');
    }
  }
}

export async function handleMatchImageProxy(req: Request, res: Response): Promise<void> {
  const targetUrl = String(req.query.url || '');
  if (!targetUrl) {
    res.status(400).end();
    return;
  }
  try {
    await assertSafeExternalUrl(targetUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const upstream = await fetch(targetUrl, {
      headers: {
        'User-Agent': MATCHES_USER_AGENT,
        Referer: targetUrl.includes('siretv.net') ? 'https://siretv.net/' : MATCHES_BASE_ORIGIN,
      },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (!upstream.ok || !upstream.body) {
      res.status(404).end();
      return;
    }
    const contentType = upstream.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) {
      res.status(415).end();
      return;
    }
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    const stream = Readable.fromWeb(upstream.body as unknown as import('stream/web').ReadableStream);
    stream.on('error', () => {
      if (!res.headersSent) res.status(502).end();
      else res.destroy();
    });
    res.on('close', () => {
      if (!res.writableEnded) stream.destroy();
    });
    stream.pipe(res);
  } catch {
    res.status(502).end();
  }
}

const AD_SCRIPT_RE =
  /b7e2d91f|llvpn\.com|tag\.min\.js|disable-devtools|DisableDevtool|telegram|t\.me\/|betting|googlesyndication|doubleclick|popunder|adsterra/i;

function escapeHtmlAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function safeJsonForScript(value: string): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

export function sanitizeMatchEmbedHtml(html: string, finalUrl: string): string {
  let origin = '';
  try {
    const u = new URL(finalUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new Error('Unsupported embed scheme');
    }
    origin = u.origin;
  } catch {
    origin = MATCHES_BASE_ORIGIN.replace(/\/+$/, '');
  }

  // Strip ad, Telegram promo, popunder, and anti-devtools script tags (single-tag non-greedy)
  let cleaned = html.replace(
    /<script\b[^>]*>(?:(?!<\/script>)[\s\S])*?<\/script>/gi,
    (tag) => (AD_SCRIPT_RE.test(tag) ? '' : tag)
  );

  // Strip any existing <base> tags so our base href always wins
  cleaned = cleaned.replace(/<base\b[^>]*>/gi, '');

  const baseHref = escapeHtmlAttr(finalUrl);
  const originLiteral = safeJsonForScript(origin);

  const injection = `<base href="${baseHref}">
<style>
  html, body {
    margin: 0 !important;
    padding: 0 !important;
    width: 100vw !important;
    height: 100vh !important;
    overflow: hidden !important;
    background: #000 !important;
  }
  .player-container, #rmpPlayer, video {
    width: 100vw !important;
    height: 100vh !important;
    max-width: 100vw !important;
    max-height: 100vh !important;
    object-fit: contain !important;
    background: #000 !important;
  }
  .embed-btn, #embedModal, .albaplayer_name,
  [class*="telegram"], [id*="telegram"], [class*="promo"], [id*="promo"],
  [class*="betting"], [id*="betting"], a[href*="t.me/"] {
    display: none !important;
    visibility: hidden !important;
    pointer-events: none !important;
  }
  .rmp-control-bar, .rmp-module-area, .rmp-overlay-button {
    opacity: 0;
    transition: opacity 150ms ease;
  }
  body.zen-controls-open .rmp-control-bar,
  body.zen-controls-open .rmp-module-area {
    opacity: 1;
  }
</style>
<script>
(function () {
  window.__isTV = true;
  window.open = function () { return null; };
  var EMBED_ORIGIN = ${originLiteral};
  var AD_RE = /b7e2d91f|llvpn\\.com|tag\\.min\\.js|telegram|t\\.me\\/|betting|googlesyndication|doubleclick|popunder|adsterra/i;

  // In-memory storage shim when rendered inside a strict opaque-origin sandbox
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    try {
      var test = window[name];
      test.setItem('__z', '1');
      test.removeItem('__z');
    } catch (_e) {
      var store = {};
      var shim = {
        getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
        setItem: function (k, v) { store[k] = String(v); },
        removeItem: function (k) { delete store[k]; },
        clear: function () { store = {}; },
        key: function (i) { return Object.keys(store)[i] || null; },
        get length() { return Object.keys(store).length; }
      };
      try { Object.defineProperty(window, name, { value: shim, configurable: true }); } catch (_err) {}
    }
  });

  // Resolve root-relative API calls (e.g. /kt) against the real player origin
  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      if (typeof input === 'string' && input.charAt(0) === '/' && input.charAt(1) !== '/') {
        if (AD_RE.test(input)) return Promise.resolve(new Response('', { status: 204 }));
        input = EMBED_ORIGIN + input;
      } else if (typeof input === 'string' && AD_RE.test(input)) {
        return Promise.resolve(new Response('', { status: 204 }));
      }
      return origFetch.call(this, input, init);
    };
  }
  var origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    if (typeof url === 'string' && url.charAt(0) === '/' && url.charAt(1) !== '/') {
      arguments[1] = EMBED_ORIGIN + url;
    }
    return origOpen.apply(this, arguments);
  };

  // Block runtime ad/Telegram script injection
  function isBlockedNode(node) {
    if (!node || !node.tagName) return false;
    var tag = node.tagName.toUpperCase();
    if (tag === 'SCRIPT' && AD_RE.test(node.src || node.textContent || '')) return true;
    if (tag === 'IFRAME' && AD_RE.test(node.src || '')) return true;
    if (tag === 'A' && /t\\.me\\/|telegram/i.test(node.href || '')) return true;
    return false;
  }
  var origAppend = Node.prototype.appendChild;
  Node.prototype.appendChild = function (node) {
    if (isBlockedNode(node)) return node;
    return origAppend.call(this, node);
  };

  // Hide ad/Telegram overlays and force instant autoplay with controls hidden initially
  var hideTimer = null;
  function wakeControls() {
    if (!document.body) return;
    document.body.classList.add('zen-controls-open');
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(function () {
      document.body.classList.remove('zen-controls-open');
    }, 2000);
  }
  ['mousemove', 'keydown', 'touchstart'].forEach(function (ev) {
    window.addEventListener(ev, wakeControls, { passive: true });
  });

  function tryAutoplay(v) {
    if (!v || v.__zenAutoStarted) return;
    v.__zenAutoStarted = true;
    v.setAttribute('playsinline', '');
    v.setAttribute('autoplay', '');
    v.autoplay = true;
    v.playsInline = true;
    var p = v.play();
    if (p && typeof p.catch === 'function') {
      p.catch(function () {
        v.muted = true;
        var p2 = v.play();
        if (p2 && typeof p2.catch === 'function') p2.catch(function () {});
        var unmute = function () {
          v.muted = false;
          window.removeEventListener('pointerdown', unmute, true);
          window.removeEventListener('keydown', unmute, true);
        };
        window.addEventListener('pointerdown', unmute, true);
        window.addEventListener('keydown', unmute, true);
      });
    }
  }

  function sweep() {
    var vids = document.querySelectorAll('video');
    for (var i = 0; i < vids.length; i++) tryAutoplay(vids[i]);
    var divs = document.querySelectorAll('div, section, aside');
    for (var j = 0; j < divs.length; j++) {
      var el = divs[j];
      if (!el || el.querySelector('video')) continue;
      var txt = (el.textContent || '');
      if (txt.length > 0 && txt.length < 400 && /Top Betting Channel|Football Betting Predictions|subscribers earning daily/i.test(txt)) {
        el.remove();
      }
    }
  }
  var mo = new MutationObserver(sweep);
  mo.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', sweep);
  setInterval(sweep, 800);
})();
</script>`;

  if (/<head\b[^>]*>/i.test(cleaned)) {
    return cleaned.replace(/<head\b[^>]*>/i, (m) => `${m}\n${injection}`);
  }
  return `${injection}\n${cleaned}`;
}

export async function handleMatchEmbedProxy(req: Request, res: Response): Promise<void> {
  const targetUrl = String(req.query.url || '').trim();
  const rawRef = String(req.query.ref || '').trim();
  if (!targetUrl) {
    res.status(400).send('Missing url');
    return;
  }

  let referer = MATCHES_BASE_ORIGIN;
  if (rawRef) {
    try {
      const refParsed = new URL(rawRef);
      if (refParsed.protocol === 'http:' || refParsed.protocol === 'https:') {
        referer = refParsed.toString();
      }
    } catch {
      // Keep default referer
    }
  }

  try {
    const { finalUrl, body } = await fetchPageWithSafeRedirects(targetUrl, referer, 15_000, 5);
    const sanitized = sanitizeMatchEmbedHtml(body, finalUrl);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.status(200).send(sanitized);
  } catch (err) {
    res.status(502).send(err instanceof Error ? err.message : 'Unable to load match player.');
  }
}
