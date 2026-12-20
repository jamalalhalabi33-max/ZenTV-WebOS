/**
 * 1:1 TypeScript port of ZenTV's SearchMatcher.kt
 *
 * Guarantees:
 * - Case-insensitive across Latin, Turkish (I/ı, İ/i, ş, ç, ğ, ü, ö), Arabic diacritics
 *   and letter forms (أ/إ/آ/ٱ -> ا, ى/ی -> ي, ة/ھ/ۀ -> ه, ؤ -> و, ئ -> ي, ک -> ك),
 *   Eastern Arabic & Persian digits -> ASCII 0-9, and decomposed Unicode accents.
 * - Exact (1000), Prefix (950), Word-boundary substring (900), Literal substring (840),
 *   Space-collapsed compact match (780).
 * - Multi-token + per-token bounded Damerau-Levenshtein typo & transposition tolerance
 *   ("beni" finds "bein", "xyzw abco" finds "xyzw abcd") plus Seller's semi-global matching.
 */

interface QueryToken {
  text: string;
  maxDist: number;
  mask: bigint;
  minRequiredBits: number;
}

export interface PreparedQuery {
  rawQuery: string;
  normQuery: string;
  compactQuery: string;
  tokens: QueryToken[];
}

function charBit(ch: string): number {
  const code = ch.charCodeAt(0);
  if (code >= 97 && code <= 122) return code - 97; // a-z -> 0..25
  if (code >= 48 && code <= 57) return 26 + (code - 48); // 0-9 -> 26..35
  return 36 + (code % 28); // Arabic / other -> 36..63
}

function countBits(n: bigint): number {
  let count = 0;
  let v = n;
  while (v > 0n) {
    v &= v - 1n;
    count++;
  }
  return count;
}

function computeMask(text: string): bigint {
  let mask = 0n;
  for (let i = 0; i < text.length; i++) {
    mask |= 1n << BigInt(charBit(text[i]));
  }
  return mask;
}

function maxAllowedEdits(len: number): number {
  if (len <= 2) return 0;
  if (len <= 4) return 1;
  if (len <= 8) return 2;
  return 3;
}

export function normalizeSearchText(raw: string): { norm: string; mask: bigint } {
  if (!raw) return { norm: '', mask: 0n };
  const nfkd = raw.normalize('NFKD');
  let out = '';
  let mask = 0n;
  let lastWasSpace = true;

  for (let i = 0; i < nfkd.length; i++) {
    const ch = nfkd[i];
    const code = ch.charCodeAt(0);

    // Strip combining marks, Arabic Tashkeel/Harakat, and Arabic tatweel
    if (
      (code >= 0x0300 && code <= 0x036f) ||
      (code >= 0x064b && code <= 0x065f) ||
      code === 0x0670 ||
      (code >= 0x06d6 && code <= 0x06ed) ||
      code === 0x0640
    ) {
      continue;
    }

    // Special Turkish / European Latin foldings
    if (ch === '\u0131' || ch === '\u0130') {
      out += 'i';
      mask |= 1n << BigInt(charBit('i'));
      lastWasSpace = false;
    } else if (ch === '\u00df') {
      out += 'ss';
      mask |= 1n << BigInt(charBit('s'));
      lastWasSpace = false;
    } else if (ch === '\u00e6' || ch === '\u00c6') {
      out += 'ae';
      mask |= (1n << BigInt(charBit('a'))) | (1n << BigInt(charBit('e')));
      lastWasSpace = false;
    } else if (ch === '\u0153' || ch === '\u0152') {
      out += 'oe';
      mask |= (1n << BigInt(charBit('o'))) | (1n << BigInt(charBit('e')));
      lastWasSpace = false;
    } else if (ch === '\u00f8' || ch === '\u00d8') {
      out += 'o';
      mask |= 1n << BigInt(charBit('o'));
      lastWasSpace = false;
    } else if (ch === '\u0142' || ch === '\u0141') {
      out += 'l';
      mask |= 1n << BigInt(charBit('l'));
      lastWasSpace = false;
    } else if (ch === '\u0111' || ch === '\u0110') {
      out += 'd';
      mask |= 1n << BigInt(charBit('d'));
      lastWasSpace = false;
    }
    // Arabic & Persian letter variant unification
    else if (ch === '\u0623' || ch === '\u0625' || ch === '\u0622' || ch === '\u0671') {
      out += '\u0627';
      mask |= 1n << BigInt(charBit('\u0627'));
      lastWasSpace = false;
    } else if (ch === '\u0649' || ch === '\u06cc' || ch === '\u0626') {
      out += '\u064a';
      mask |= 1n << BigInt(charBit('\u064a'));
      lastWasSpace = false;
    } else if (ch === '\u0629' || ch === '\u06be' || ch === '\u06c0') {
      out += '\u0647';
      mask |= 1n << BigInt(charBit('\u0647'));
      lastWasSpace = false;
    } else if (ch === '\u0624') {
      out += '\u0648';
      mask |= 1n << BigInt(charBit('\u0648'));
      lastWasSpace = false;
    } else if (ch === '\u06a9') {
      out += '\u0643';
      mask |= 1n << BigInt(charBit('\u0643'));
      lastWasSpace = false;
    }
    // Eastern Arabic & Persian digits -> ASCII 0-9
    else if (code >= 0x0660 && code <= 0x0669) {
      const d = String(code - 0x0660);
      out += d;
      mask |= 1n << BigInt(charBit(d));
      lastWasSpace = false;
    } else if (code >= 0x06f0 && code <= 0x06f9) {
      const d = String(code - 0x06f0);
      out += d;
      mask |= 1n << BigInt(charBit(d));
      lastWasSpace = false;
    } else if (/[\p{L}\p{N}]/u.test(ch)) {
      const lower = ch.toLowerCase();
      out += lower;
      mask |= 1n << BigInt(charBit(lower));
      lastWasSpace = false;
    } else if (!lastWasSpace) {
      out += ' ';
      lastWasSpace = true;
    }
  }

  return { norm: out.trim(), mask };
}

function boundedDamerauLevenshtein(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev2 = new Array<number>(n + 1).fill(0);
  let prev1 = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev1[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ai = a[i - 1];
    for (let j = 1; j <= n; j++) {
      const cost = ai === b[j - 1] ? 0 : 1;
      let v = Math.min(prev1[j] + 1, curr[j - 1] + 1, prev1[j - 1] + cost);
      if (i >= 2 && j >= 2 && ai === b[j - 2] && a[i - 2] === b[j - 1]) {
        const trans = prev2[j - 2] + 1;
        if (trans < v) v = trans;
      }
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev2;
    prev2 = prev1;
    prev1 = curr;
    curr = tmp;
  }

  return prev1[n];
}

function semiGlobalDamerauLevenshtein(pattern: string, text: string, maxDist: number): number {
  const m = pattern.length;
  const n = text.length;
  if (m === 0) return 0;
  if (n === 0) return m;

  let prev2 = new Array<number>(n + 1).fill(0);
  let prev1 = new Array<number>(n + 1).fill(0);
  let curr = new Array<number>(n + 1).fill(0);

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const pi = pattern[i - 1];
    for (let j = 1; j <= n; j++) {
      const cost = pi === text[j - 1] ? 0 : 1;
      let v = Math.min(prev1[j] + 1, curr[j - 1] + 1, prev1[j - 1] + cost);
      if (i >= 2 && j >= 2 && pi === text[j - 2] && pattern[i - 2] === text[j - 1]) {
        const trans = prev2[j - 2] + 1;
        if (trans < v) v = trans;
      }
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev2;
    prev2 = prev1;
    prev1 = curr;
    curr = tmp;
  }

  let best = prev1[0];
  for (let j = 1; j <= n; j++) {
    if (prev1[j] < best) best = prev1[j];
  }
  return best;
}

export function prepareQuery(rawQuery: string | null | undefined): PreparedQuery | null {
  if (!rawQuery || !rawQuery.trim()) return null;
  const { norm } = normalizeSearchText(rawQuery);
  if (!norm) return null;
  const compactQuery = norm.replace(/ /g, '');
  if (!compactQuery) return null;

  const rawTokens = norm.split(' ').filter(Boolean);
  if (!rawTokens.length) return null;

  const tokens: QueryToken[] = rawTokens.map((text) => {
    const maxDist = maxAllowedEdits(text.length);
    const mask = computeMask(text);
    const minRequiredBits = Math.max(0, countBits(mask) - maxDist);
    return { text, maxDist, mask, minRequiredBits };
  });

  return {
    rawQuery: rawQuery.trim(),
    normQuery: norm,
    compactQuery,
    tokens,
  };
}

export function scoreTarget(prepared: PreparedQuery, target: string | null | undefined): number {
  if (!target) return 0;
  const { norm: normTarget, mask: targetMask } = normalizeSearchText(target);
  if (!normTarget) return 0;

  const q = prepared.normQuery;
  if (normTarget === q) return 1000;
  if (normTarget.startsWith(q)) return 950;

  const subIdx = normTarget.indexOf(q);
  if (subIdx >= 0) {
    return subIdx === 0 || normTarget[subIdx - 1] === ' ' ? 900 : 840;
  }

  for (const qt of prepared.tokens) {
    if (countBits(targetMask & qt.mask) < qt.minRequiredBits) {
      return 0;
    }
  }

  const compactTarget = normTarget.replace(/ /g, '');
  if (compactTarget.includes(prepared.compactQuery)) {
    return 780;
  }

  const targetTokens = normTarget.split(' ').filter(Boolean);
  const targetMasks = targetTokens.map(computeMask);

  let totalEditDist = 0;
  for (const qt of prepared.tokens) {
    if (normTarget.includes(qt.text) || compactTarget.includes(qt.text)) {
      continue;
    }
    if (qt.maxDist <= 0) return 0;

    let bestDist = Infinity;
    for (let ti = 0; ti < targetTokens.length; ti++) {
      const tt = targetTokens[ti];
      if (countBits(targetMasks[ti] & qt.mask) < qt.minRequiredBits) continue;

      if (Math.abs(tt.length - qt.text.length) <= qt.maxDist) {
        const d = boundedDamerauLevenshtein(qt.text, tt, qt.maxDist);
        if (d < bestDist) {
          bestDist = d;
          if (bestDist === 0) break;
        }
      }
      if (tt.length > qt.text.length && bestDist > 1) {
        const sd = semiGlobalDamerauLevenshtein(qt.text, tt, qt.maxDist);
        if (sd < bestDist) {
          bestDist = sd;
          if (bestDist === 0) break;
        }
      }
    }

    if (bestDist > qt.maxDist && targetTokens.length > 1) {
      const sdCompact = semiGlobalDamerauLevenshtein(qt.text, compactTarget, qt.maxDist);
      if (sdCompact < bestDist) bestDist = sdCompact;
    }

    if (bestDist > qt.maxDist) {
      if (prepared.tokens.length === 1 && Math.abs(compactTarget.length - prepared.compactQuery.length) <= qt.maxDist) {
        const d = boundedDamerauLevenshtein(prepared.compactQuery, compactTarget, qt.maxDist);
        if (d <= qt.maxDist) return Math.max(1, 680 - d * 70);
      }
      return 0;
    }

    totalEditDist += bestDist;
  }

  const multiWordPenalty = prepared.tokens.length === 1 && targetTokens.length > 1 ? 10 : 0;
  return Math.max(1, 720 - totalEditDist * 70 - multiWordPenalty);
}

/**
 * Filters and ranks items using ZenTV's SearchMatcher scoring rules while preserving
 * relative order for equal scores.
 */
export function filterAndRank<T>(
  items: T[],
  rawQuery: string | null | undefined,
  selector: (item: T) => string | null | undefined
): T[] {
  const prepared = prepareQuery(rawQuery);
  if (!prepared || items.length === 0) return items;

  const scored: Array<{ item: T; score: number; index: number }> = [];
  for (let i = 0; i < items.length; i++) {
    const s = scoreTarget(prepared, selector(items[i]));
    if (s > 0) {
      scored.push({ item: items[i], score: s, index: i });
    }
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return scored.map((entry) => entry.item);
}
