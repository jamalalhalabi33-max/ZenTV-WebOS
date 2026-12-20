import type { FavoriteCategory, StalkerMediaItem, StalkerPortal } from '../types';
import { fetchOrderedList } from './api';
import { normalizeArabicDigits } from './beinMatcher';

const NOISE_TOKEN_RE =
  /\b(?:4k|8k|uhd|fhd|hd|sd|hevc|h264|h265|x264|x265|60fps|50fps|30fps|1080p|720p|2160p|raw|low)\b/gi;
const BEIN_ANCHORED_NUM_RE =
  /(?:bein|بي\s*ان|بين|sports?|سبورت)\s*(?:sports?|سبورت)?\s*[-–:|#]*\s*([1-9][0-9]?)(?!\d)/i;
const EXPLICIT_NUM_RE = /(?:^|[^\d])([1-9][0-9]?)(?!\d)/g;
const EXCLUDED_LANG_WORD_RE = /\b(?:en|fr|tr)\b/i;

const CATEGORY_CACHE_TTL_MS = 10 * 60_000;
const categoryItemsCache = new Map<string, { items: StalkerMediaItem[]; fetchedAt: number }>();

export function invalidateBeinCategoryCache(favCategoryId?: string): void {
  if (favCategoryId) categoryItemsCache.delete(favCategoryId);
  else categoryItemsCache.clear();
}

function isBeinBrand(lower: string): boolean {
  return lower.includes('bein') || lower.includes('بي ان') || lower.includes('بين');
}

function isVariantOrNonMatch(lower: string, includeLangCheck: boolean): boolean {
  if (
    lower.includes('max') ||
    lower.includes('xtra') ||
    lower.includes('extra') ||
    lower.includes('news') ||
    lower.includes('afc') ||
    lower.includes('nba')
  ) {
    return true;
  }
  if (includeLangCheck) {
    if (
      lower.includes('english') ||
      lower.includes('french') ||
      lower.includes('turk') ||
      EXCLUDED_LANG_WORD_RE.test(lower)
    ) {
      return true;
    }
  }
  return false;
}

export function extractExplicitChannelNumber(rawName: string): number | null {
  if (!rawName || !rawName.trim()) return null;
  const normalized = normalizeArabicDigits(rawName);
  const cleaned = normalized.replace(NOISE_TOKEN_RE, ' ');

  const anchored = cleaned.match(BEIN_ANCHORED_NUM_RE)?.[1];
  if (anchored) {
    const n = Number(anchored);
    if (n >= 1 && n <= 25) return n;
  }

  const nums: number[] = [];
  EXPLICIT_NUM_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EXPLICIT_NUM_RE.exec(cleaned)) !== null) {
    const n = Number(match[1]);
    if (n >= 1 && n <= 25) nums.push(n);
  }
  return nums.length > 0 ? nums[nums.length - 1] : null;
}

export function pickChannelForNumber<T>(
  items: T[],
  channelNumber: number,
  nameProvider: (item: T) => string
): T | null {
  if (!items.length || channelNumber < 1 || channelNumber > 9) return null;

  const explicitMatches = items.filter(
    (item) => extractExplicitChannelNumber(nameProvider(item)) === channelNumber
  );

  if (explicitMatches.length > 0) {
    return (
      explicitMatches.find((item) => {
        const lower = nameProvider(item).toLowerCase();
        return isBeinBrand(lower) && !isVariantOrNonMatch(lower, true);
      }) ||
      explicitMatches.find((item) => {
        const lower = nameProvider(item).toLowerCase();
        return isBeinBrand(lower) && !isVariantOrNonMatch(lower, false);
      }) ||
      explicitMatches.find((item) => {
        const lower = nameProvider(item).toLowerCase();
        return !isVariantOrNonMatch(lower, false);
      }) ||
      explicitMatches[0]
    );
  }

  const targetIdx = channelNumber - 1;
  if (targetIdx >= 0 && targetIdx < items.length) {
    const positional = items[targetIdx];
    const explicit = extractExplicitChannelNumber(nameProvider(positional));
    if (explicit === null) return positional;
  }

  return null;
}

export async function loadFavoriteLiveCategoryChannels(
  favCategory: FavoriteCategory,
  portal: StalkerPortal
): Promise<{ items: StalkerMediaItem[]; updatedPortal: StalkerPortal }> {
  const cached = categoryItemsCache.get(favCategory.id);
  if (cached && Date.now() - cached.fetchedAt < CATEGORY_CACHE_TTL_MS && cached.items.length > 0) {
    return { items: cached.items, updatedPortal: portal };
  }

  const collected: StalkerMediaItem[] = [];
  const seen = new Set<string>();
  let currentPortal = portal;
  const maxPages = 5;

  for (let page = 1; page <= maxPages && collected.length < 400; page++) {
    const { result, portal: nextPortal } = await fetchOrderedList({
      portal: currentPortal,
      mediaType: 'itv',
      categoryId: favCategory.categoryId || '*',
      page,
    });
    currentPortal = nextPortal;
    if (!result.items.length) break;

    let added = 0;
    for (const item of result.items) {
      if (item.kind !== 'channel') continue;
      const key = `${item.id}:${item.cmd}`;
      if (!seen.has(key)) {
        seen.add(key);
        collected.push(item);
        added++;
      }
    }
    if (!result.hasMore || added === 0) break;
  }

  if (collected.length > 0) {
    categoryItemsCache.set(favCategory.id, { items: collected, fetchedAt: Date.now() });
  }
  return { items: collected, updatedPortal: currentPortal };
}

export async function resolveBeinChannelTarget(params: {
  selectedCategoryId: string;
  channelNumber: number;
  favoriteCategories: FavoriteCategory[];
  portals: StalkerPortal[];
}): Promise<{
  portal: StalkerPortal;
  item: StalkerMediaItem;
  playlist: StalkerMediaItem[];
} | null> {
  const { selectedCategoryId, channelNumber, favoriteCategories, portals } = params;
  if (!selectedCategoryId || channelNumber < 1 || channelNumber > 9) return null;

  const favCat = favoriteCategories.find(
    (c) => c.id === selectedCategoryId && c.mediaType === 'itv'
  );
  if (!favCat) return null;

  const portal = portals.find((p) => p.id === favCat.portalId);
  if (!portal) return null;

  const { items, updatedPortal } = await loadFavoriteLiveCategoryChannels(favCat, portal);
  const picked = pickChannelForNumber(items, channelNumber, (it) => it.name);
  if (!picked) return null;

  return {
    portal: updatedPortal,
    item: picked,
    playlist: items,
  };
}
