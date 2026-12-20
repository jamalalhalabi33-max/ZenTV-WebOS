import zlib from 'node:zlib';
import type { BeinScheduleEntry, SportMatch } from '../src/types.ts';
import {
  findBeinChannelInSchedule,
  normalizeArabicDigits,
} from '../src/lib/beinMatcher.ts';
import { assertSafeExternalUrl } from './stalkerEngine.ts';

const YALLAKORA_URL = 'https://www.yallakora.com/match-center';
const PRIMARY_EPG_URLS = [
  'https://epgshare01.online/epgshare01/epg_ripper_BEIN1.xml.gz',
  'https://raw.githubusercontent.com/epgshare01/share01/master/epg_ripper_BEIN1.xml.gz',
];
const BEIN_WEB_FALLBACK_URLS = [
  'https://www.bein.com/ar/todays-schedule/',
  'https://www.bein.com/ar/epg/',
];
const BEIN_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
let cachedEntries: BeinScheduleEntry[] = [];
let cachedFetchedAt = 0;
let cachedExpiresAt = 0;
let inflightRefresh: Promise<BeinScheduleEntry[]> | null = null;

function computeNext03AmLocalMs(nowMs: number): number {
  const d = new Date(nowMs);
  d.setHours(3, 0, 0, 0);
  if (d.getTime() <= nowMs) {
    d.setDate(d.getDate() + 1);
  }
  return d.getTime();
}

function isCacheExpired(nowMs: number): boolean {
  if (!cachedEntries.length || !cachedFetchedAt) return true;
  if (cachedExpiresAt > 0 && nowMs >= cachedExpiresAt) return true;
  return nowMs - cachedFetchedAt >= CACHE_TTL_MS;
}

/**
 * Converts an HH:mm wall-clock time in Africa/Cairo for the Cairo date of `nowMs`
 * into an accurate UTC epoch millisecond timestamp (DST-safe via Intl).
 */
function parseCairoTodayClockMs(hhmm: string, nowMs: number): number {
  if (!hhmm) return 0;
  const clean = normalizeArabicDigits(hhmm).trim();
  const parts = clean.split(/[:：]/);
  if (parts.length !== 2) return 0;
  const targetH = Number(parts[0].trim());
  const targetM = Number(parts[1].trim());
  if (!Number.isInteger(targetH) || targetH < 0 || targetH > 23) return 0;
  if (!Number.isInteger(targetM) || targetM < 0 || targetM > 59) return 0;

  try {
    const cairoDateParts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(nowMs));
    const y = Number(cairoDateParts.find((p) => p.type === 'year')?.value);
    const mo = Number(cairoDateParts.find((p) => p.type === 'month')?.value);
    const da = Number(cairoDateParts.find((p) => p.type === 'day')?.value);
    if (!y || !mo || !da) return 0;

    // Approximate UTC time, then refine using Cairo's actual offset at that instant
    const naiveUtc = Date.UTC(y, mo - 1, da, targetH, targetM, 0, 0);
    const tzFmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const p = tzFmt.formatToParts(new Date(naiveUtc));
    const cy = Number(p.find((x) => x.type === 'year')?.value);
    const cmo = Number(p.find((x) => x.type === 'month')?.value);
    const cda = Number(p.find((x) => x.type === 'day')?.value);
    let ch = Number(p.find((x) => x.type === 'hour')?.value);
    if (ch === 24) ch = 0;
    const cmi = Number(p.find((x) => x.type === 'minute')?.value);
    const cairoAtNaive = Date.UTC(cy, cmo - 1, cda, ch, cmi, 0, 0);
    const offsetMs = cairoAtNaive - naiveUtc;
    return naiveUtc - offsetMs;
  } catch {
    const fallback = new Date(nowMs);
    fallback.setHours(targetH, targetM, 0, 0);
    return fallback.getTime();
  }
}

function cleanEntities(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#039;|&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractBeinChannelNumber(raw: string): number | null {
  const normalized = normalizeArabicDigits(raw).toLowerCase();
  if (
    !normalized.includes('bein') &&
    !normalized.includes('بي ان') &&
    !normalized.includes('بي أن') &&
    !normalized.includes('بين')
  ) {
    return null;
  }
  if (
    normalized.includes('xtra') ||
    normalized.includes('extra') ||
    normalized.includes('اكسترا') ||
    normalized.includes('إكسترا') ||
    normalized.includes('news') ||
    normalized.includes('الاخبارية') ||
    normalized.includes('max') ||
    normalized.includes('ماكس') ||
    normalized.includes('afc') ||
    normalized.includes('nba') ||
    /\ben\b/.test(normalized) ||
    /\bfr\b/.test(normalized) ||
    normalized.includes('english') ||
    normalized.includes('french')
  ) {
    return null;
  }
  const match = normalized.match(/(?:bein|بي\s*ا?ن|بي\s*أن|بين)[^\d]*([1-9])(?![0-9])/);
  if (match?.[1]) {
    const n = Number(match[1]);
    if (n >= 1 && n <= 9) return n;
  }
  const isolated = normalized.match(/(?<!\d)([1-9])(?!\d)/);
  if (isolated?.[1]) {
    const n = Number(isolated[1]);
    if (n >= 1 && n <= 9) return n;
  }
  return null;
}

const YK_TOUR_HEADER_RE =
  /(?:class="[^"]*tour(?:Title|Name)[^"]*"[^>]*>[\s\S]*?<h[1-4][^>]*>|<h2[^>]*>)([\s\S]*?)<\/h[1-4]>/gi;
const YK_CHANNEL_RE = /class="channel[^"]*">([^<]+)<\/div>/i;
const YK_TEAMA_P_RE = /class="teams\s+teamA"[^>]*>[\s\S]*?<p>([^<]+)<\/p>/i;
const YK_TEAMB_P_RE = /class="teams\s+teamB"[^>]*>[\s\S]*?<p>([^<]+)<\/p>/i;
const YK_TIME_RE = /class="time">([^<]+)<\/span>/i;

export function parseYallakoraBeinSchedule(html: string, nowMs: number): BeinScheduleEntry[] {
  if (!html) return [];
  const entries: BeinScheduleEntry[] = [];
  const seen = new Set<string>();
  let currentLeague = '';
  let pos = 0;

  while (pos < html.length) {
    const markerIdx = html.indexOf('liItem', pos);
    if (markerIdx < 0) break;
    const divStart = html.lastIndexOf('<div', markerIdx);
    const divTagClose = divStart >= 0 ? html.indexOf('>', divStart) : -1;
    if (divStart < 0 || markerIdx - divStart > 160 || (divTagClose >= 0 && divTagClose < markerIdx)) {
      pos = markerIdx + 6;
      continue;
    }

    if (divStart > pos) {
      const preamble = html.slice(pos, divStart);
      let lastHeader = '';
      let hm: RegExpExecArray | null;
      YK_TOUR_HEADER_RE.lastIndex = 0;
      while ((hm = YK_TOUR_HEADER_RE.exec(preamble)) !== null) {
        const clean = cleanEntities(hm[1]);
        if (clean.length >= 2 && clean.length <= 80) {
          lastHeader = clean;
        }
      }
      if (lastHeader) currentLeague = lastHeader;
    }

    const nextMarker = html.indexOf('liItem', markerIdx + 6);
    const endAnchor = html.indexOf('</a>', markerIdx);
    const blockEnd =
      endAnchor > markerIdx && (nextMarker < 0 || endAnchor < nextMarker)
        ? Math.min(html.length, endAnchor + 16)
        : nextMarker > markerIdx
          ? nextMarker
          : Math.min(html.length, markerIdx + 2500);
    const block = html.slice(divStart, blockEnd);
    pos = Math.max(markerIdx + 6, blockEnd);

    const chRaw = block.match(YK_CHANNEL_RE)?.[1]?.trim() || '';
    const chNum = extractBeinChannelNumber(chRaw);
    if (!chNum) continue;

    const homeName = cleanEntities(block.match(YK_TEAMA_P_RE)?.[1] || '');
    const awayName = cleanEntities(block.match(YK_TEAMB_P_RE)?.[1] || '');
    if (homeName.length < 2 || awayName.length < 2) continue;

    const hhmm = block.match(YK_TIME_RE)?.[1]?.trim() || '';
    const startMs = parseCairoTodayClockMs(hhmm, nowMs);
    const stopMs = startMs > 0 ? startMs + 115 * 60_000 : 0;

    const dedupeKey = `${chNum}:${homeName}:${awayName}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    entries.push({
      homeName,
      awayName,
      channelNumber: chNum,
      startEpochMs: startMs,
      stopEpochMs: stopMs,
      leagueName: currentLeague,
    });
  }

  return entries;
}

const EXCLUDED_LANG_MARKERS = [
  '_en', '.en', 'english', '_fr', '.fr', 'french', '_tr', '.tr', 'turk',
  '_es', 'spain', 'espanol', 'aus', 'usa', 'hk', 'my', 'sg', 'th', 'id', 'ph', 'nz',
];

function resolveArabicBeinChannel1To9(channelId: string, displayNames: string[]): number | null {
  const idLower = channelId.toLowerCase();
  const joined = displayNames.join(' ').trim();
  const combined = `${idLower} ${joined.toLowerCase()}`;
  if (!combined.includes('bein')) return null;
  if (
    combined.includes('xtra') ||
    combined.includes('extra') ||
    combined.includes('news') ||
    combined.includes('afc') ||
    combined.includes('nba')
  ) {
    return null;
  }
  for (const m of EXCLUDED_LANG_MARKERS) {
    if (combined.includes(m)) return null;
  }
  const hasArabic =
    idLower.includes('_ar') ||
    idLower.includes('.ar') ||
    /[\u0600-\u06FF]/.test(joined) ||
    combined.includes('arabic') ||
    combined.includes('العربية');
  if (!hasArabic) return null;

  const extractNum = (raw: string): number | null => {
    const no4k = normalizeArabicDigits(raw).replace(/\b4k\b/gi, ' ');
    const direct = no4k.match(
      /(?:bein(?:[_\s-]*sports)?(?:[_\s-]*(?:hd|uhd|4k))?[_\s-]*)([1-9])(?![0-9])/i
    )?.[1];
    if (direct) return Number(direct);
    const digits = [...no4k.matchAll(/(?<!\d)([1-9])(?!\d)/g)].map((m) => Number(m[1]));
    return digits.length === 1 ? digits[0] : null;
  };
  return extractNum(channelId) ?? extractNum(joined);
}

const TEAM_SPLIT_PATTERNS = [
  /\s+(?:ضد|أمام|امام|في مواجهة|x|vs\.?|v\.?)\s+/i,
  /\s*×\s*/,
  /\s+[-–—]\s+/,
];

function extractTeamsFromTitle(title: string, subTitle: string, desc: string): [string, string] | null {
  for (const raw of [title, subTitle, desc]) {
    if (!raw || !raw.trim()) continue;
    let cleaned = raw
      .trim()
      .replace(/^(?:بث مباشر|مباشر|مباراة|match|live)\s*[:\-–—|]*\s*/i, '');
    const prefixed = cleaned.match(/^[^:|\-–—]{2,48}[:|]\s*(.+)$/);
    if (prefixed && TEAM_SPLIT_PATTERNS.some((re) => re.test(prefixed[1]))) {
      cleaned = prefixed[1].trim();
    }
    cleaned = cleaned.replace(/\([^)]*\)/g, ' ').trim();
    for (const re of TEAM_SPLIT_PATTERNS) {
      const parts = cleaned.split(re);
      if (parts.length >= 2) {
        const left = parts[0].split('|')[0].split('(')[0].trim();
        const right = parts[1].split('|')[0].split('(')[0].trim();
        if (left.length >= 2 && right.length >= 2) return [left, right];
      }
    }
  }
  return null;
}

function parseXmltvTimestamp(raw: string): number {
  const clean = raw.trim();
  const m = clean.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{2}:?\d{2})?/);
  if (!m) return 0;
  const [, y, mo, d, h, mi, s = '00', tz] = m;
  let offsetStr = '+03:00';
  if (tz) {
    offsetStr = tz.includes(':') ? tz : `${tz.slice(0, 3)}:${tz.slice(3)}`;
  }
  const ms = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}${offsetStr}`);
  return Number.isFinite(ms) ? ms : 0;
}

function parseXmltvBeinSchedule(xml: string, nowMs: number): BeinScheduleEntry[] {
  const channelMap = new Map<string, number>();
  const chRe = /<channel\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/channel>/gi;
  let cm: RegExpExecArray | null;
  while ((cm = chRe.exec(xml)) !== null) {
    const id = cm[1];
    const body = cm[2];
    const names: string[] = [];
    for (const nm of body.matchAll(/<display-name\b[^>]*>([\s\S]*?)<\/display-name>/gi)) {
      names.push(cleanEntities(nm[1]));
    }
    const chNum = resolveArabicBeinChannel1To9(id, names);
    if (chNum) channelMap.set(id, chNum);
  }
  if (!channelMap.size) return [];

  const startOfDay = new Date(nowMs);
  startOfDay.setHours(0, 0, 0, 0);
  const dayStartMs = startOfDay.getTime();
  const paddedStart = dayStartMs - 3 * 3600_000;
  const paddedEnd = dayStartMs + 27 * 3600_000;

  const entries: BeinScheduleEntry[] = [];
  const seen = new Set<string>();
  const progRe = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/gi;
  let pm: RegExpExecArray | null;
  while ((pm = progRe.exec(xml)) !== null) {
    const attrs = pm[1];
    const body = pm[2];
    const chId = attrs.match(/channel="([^"]+)"/i)?.[1] || '';
    const chNum = channelMap.get(chId);
    if (!chNum) continue;

    const startMs = parseXmltvTimestamp(attrs.match(/start="([^"]+)"/i)?.[1] || '');
    const stopMs = parseXmltvTimestamp(attrs.match(/stop="([^"]+)"/i)?.[1] || '');
    if (!startMs || !stopMs || stopMs <= dayStartMs || startMs >= paddedEnd || stopMs <= paddedStart) {
      continue;
    }

    const title = cleanEntities(body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
    const subTitle = cleanEntities(body.match(/<sub-title\b[^>]*>([\s\S]*?)<\/sub-title>/i)?.[1] || '');
    const desc = cleanEntities(body.match(/<desc\b[^>]*>([\s\S]*?)<\/desc>/i)?.[1] || '');
    const combined = `${title} ${subTitle} ${desc}`.toLowerCase();
    if (/إعادة|تسجيل|مسجل|ملخص|replay|rerun|highlights|magazine/.test(combined)) continue;

    const pair = extractTeamsFromTitle(title, subTitle, desc);
    if (!pair) continue;

    const key = `${chNum}:${pair[0]}:${pair[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);

    entries.push({
      homeName: pair[0],
      awayName: pair[1],
      channelNumber: chNum,
      startEpochMs: startMs,
      stopEpochMs: stopMs,
      rawTitle: [title, subTitle].filter(Boolean).join(' - '),
    });
  }
  return entries;
}

async function safeFetchBuffer(url: string, timeoutMs = 12_000): Promise<Buffer | null> {
  await assertSafeExternalUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': BEIN_USER_AGENT,
        Accept: 'text/html,application/xml,application/xhtml+xml,*/*',
        'Accept-Language': 'ar,en-US;q=0.8,en;q=0.6',
        'Cache-Control': 'no-cache',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const ab = await res.arrayBuffer();
    return Buffer.from(ab);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBackendBeinSchedule(nowMs: number): Promise<BeinScheduleEntry[]> {
  // 1. Primary: Yallakora Match Center
  const ykBuf = await safeFetchBuffer(YALLAKORA_URL, 12_000);
  if (ykBuf) {
    const ykEntries = parseYallakoraBeinSchedule(ykBuf.toString('utf8'), nowMs);
    if (ykEntries.length > 0) return ykEntries;
  }

  // 2. Secondary fallback: XMLTV gzipped mirrors
  for (const url of PRIMARY_EPG_URLS) {
    const gz = await safeFetchBuffer(url, 14_000);
    if (!gz) continue;
    try {
      const xml = zlib.gunzipSync(gz).toString('utf8');
      const entries = parseXmltvBeinSchedule(xml, nowMs);
      if (entries.length > 0) return entries;
    } catch {
      // Try next mirror
    }
  }

  // 3. Tertiary fallback: beIN official Arabic web schedule
  for (const url of BEIN_WEB_FALLBACK_URLS) {
    const buf = await safeFetchBuffer(url, 10_000);
    if (!buf) continue;
    const html = buf.toString('utf8');
    const entries: BeinScheduleEntry[] = [];
    const rowRe = /<tr[^>]*class=['"][^'"]*event[^'"]*['"][^>]*>([\s\S]*?)<\/tr>/gi;
    let rm: RegExpExecArray | null;
    while ((rm = rowRe.exec(html)) !== null) {
      const row = rm[1];
      const chNum = Number(row.match(/bein[_\s-]*sports?[_\s-]*([1-9])/i)?.[1] || 0);
      if (chNum < 1 || chNum > 9) continue;
      const title = cleanEntities(
        row.match(/class=['"][^'"]*title[^'"]*['"][^>]*>([^<]+)/i)?.[1] || ''
      );
      const pair = extractTeamsFromTitle(title, '', '');
      if (!pair) continue;
      entries.push({
        homeName: pair[0],
        awayName: pair[1],
        channelNumber: chNum,
        startEpochMs: nowMs,
        stopEpochMs: nowMs + 115 * 60_000,
        rawTitle: title,
      });
    }
    if (entries.length > 0) return entries;
  }

  return [];
}

export async function getBeinSchedule(forceRefresh = false): Promise<{
  entries: BeinScheduleEntry[];
  fetchedAt: number;
  expiresAt: number;
}> {
  const nowMs = Date.now();
  if (!forceRefresh && !isCacheExpired(nowMs)) {
    return { entries: cachedEntries, fetchedAt: cachedFetchedAt, expiresAt: cachedExpiresAt };
  }

  if (!inflightRefresh) {
    inflightRefresh = fetchBackendBeinSchedule(nowMs)
      .then((entries) => {
        if (entries.length > 0) {
          cachedEntries = entries;
          cachedFetchedAt = Date.now();
          cachedExpiresAt = computeNext03AmLocalMs(cachedFetchedAt);
        }
        return cachedEntries;
      })
      .finally(() => {
        inflightRefresh = null;
      });
  }

  const entries = await inflightRefresh;
  return { entries, fetchedAt: cachedFetchedAt, expiresAt: cachedExpiresAt };
}

export async function annotateMatchesWithBeinSchedule(
  matches: SportMatch[]
): Promise<SportMatch[]> {
  if (!matches.length) return matches;
  const { entries } = await getBeinSchedule(false);
  if (!entries.length) return matches;

  return matches.map((m) => {
    const chNum = findBeinChannelInSchedule(m, entries);
    if (!chNum) return m;
    return {
      ...m,
      beinChannelNumber: chNum,
      channelLabel: `beIN SPORTS ${chNum}`,
    };
  });
}
