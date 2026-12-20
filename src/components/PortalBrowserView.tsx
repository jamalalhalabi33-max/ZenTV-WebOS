import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Clapperboard,
  Film,
  Folder,
  Loader2,
  Play,
  RefreshCw,
  Star,
  Tv,
} from 'lucide-react';
import type {
  FavoriteCategory,
  StalkerCategory,
  StalkerFavorite,
  StalkerMediaItem,
  StalkerMediaType,
  StalkerPortal,
} from '../types';
import { fetchCategories, fetchOrderedList, getProxiedImageUrl } from '../lib/api';
import { recallFocus, rememberFocus, waitAndFocus } from '../lib/dpad';
import { filterAndRank } from '../lib/searchMatcher';
import { useLongPress } from '../hooks/useLongPress';
import { MediaImage } from './MediaImage';

interface PortalBrowserViewProps {
  portal: StalkerPortal;
  section: StalkerMediaType | null;
  initialCategoryId?: string | null;
  initialCategoryTitle?: string | null;
  searchQuery: string;
  favorites: StalkerFavorite[];
  favoriteCategories: FavoriteCategory[];
  onSelectSection: (section: StalkerMediaType | null) => void;
  onClearInitialCategory: () => void;
  onUpdatePortal: (portal: StalkerPortal) => void;
  onPlayItem: (item: StalkerMediaItem, playlist: StalkerMediaItem[]) => void;
  onToggleFavorite: (portal: StalkerPortal, item: StalkerMediaItem) => void;
  onToggleFavoriteCategory: (portal: StalkerPortal, category: StalkerCategory) => void;
  onBackToHome: () => void;
}

const SECTION_CARDS: Array<{
  type: StalkerMediaType;
  title: string;
  icon: typeof Tv;
}> = [
  { type: 'itv', title: 'Live TV', icon: Tv },
  { type: 'vod', title: 'Movies', icon: Film },
  { type: 'series', title: 'Shows', icon: Clapperboard },
];

// Session cache for instant zero-flicker Back navigation
const categoryCache = new Map<string, StalkerCategory[]>();
const listCache = new Map<
  string,
  { items: StalkerMediaItem[]; page: number; hasMore: boolean; totalItems: number }
>();

interface CategoryCardProps {
  category: StalkerCategory;
  isFav: boolean;
  isAll: boolean;
  focusKey: string;
  isDefault: boolean;
  onOpen: () => void;
  onLongPress: () => void;
}

const CategoryCard: React.FC<CategoryCardProps> = ({
  category,
  isFav,
  isAll,
  focusKey,
  isDefault,
  onOpen,
  onLongPress,
}) => {
  const handlers = useLongPress(onOpen, isAll ? undefined : onLongPress);
  const goldVariant = isAll || isFav;

  return (
    <button
      type="button"
      data-focusable="true"
      data-focus-key={focusKey}
      data-focus-default={isDefault ? 'true' : undefined}
      data-card-variant={goldVariant ? 'gold' : undefined}
      {...handlers}
      className={`flex min-h-[72px] w-full items-center gap-3.5 rounded-xl border px-4 py-3.5 text-left ${
        isAll
          ? 'border-[#5C4A21] bg-gradient-to-br from-[#241F14] to-[#1B1915]'
          : isFav
            ? 'border-[#5C4A21] bg-[#1E1E1E]'
            : 'border-[#2C2C2C] bg-[#1E1E1E]'
      }`}
    >
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#141311]">
        {isAll ? (
          <Tv className="h-4 w-4 text-[#D4AF37]" strokeWidth={2} />
        ) : (
          <Folder
            className={`h-4 w-4 ${isFav ? 'text-[#D4AF37]' : 'text-[#9E9B93]'}`}
            strokeWidth={1.8}
          />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="font-arabic line-clamp-2 text-sm font-bold leading-snug text-[#F4F1EA]">
          {category.title}
        </div>
      </div>
      {isFav && (
        <Star
          aria-hidden="true"
          className="h-4 w-4 shrink-0 fill-[#D4AF37] text-[#D4AF37]"
        />
      )}
    </button>
  );
};

interface ChannelCardProps {
  item: StalkerMediaItem;
  imgUrl: string | null;
  isFav: boolean;
  focusKey: string;
  isDefault: boolean;
  onOpen: () => void;
  onLongPress: () => void;
}

const ChannelCard: React.FC<ChannelCardProps> = ({
  item,
  imgUrl,
  isFav,
  focusKey,
  isDefault,
  onOpen,
  onLongPress,
}) => {
  const handlers = useLongPress(onOpen, onLongPress);
  return (
    <button
      type="button"
      data-focusable="true"
      data-focus-key={focusKey}
      data-focus-default={isDefault ? 'true' : undefined}
      data-card-variant={isFav ? 'gold' : undefined}
      {...handlers}
      className={`relative flex flex-col rounded-[20px] border p-3.5 text-left ${
        isFav ? 'border-[#5C4A21] bg-[#1E1E1E]' : 'border-[#2C2C2C] bg-[#1E1E1E]'
      }`}
    >
      <div className="mb-3 flex h-24 w-full items-center justify-center overflow-hidden rounded-2xl bg-[#141311] p-3">
        <MediaImage src={imgUrl} alt={item.name} mediaType="itv" fit="contain" />
      </div>
      <div className="font-arabic line-clamp-2 min-h-[2.4rem] text-center text-sm font-bold leading-snug text-[#F4F1EA]">
        {item.name}
      </div>
      <div className="mt-1 text-center text-[11px] tabular-nums text-[#7A7872]">
        {item.number ? `CH ${item.number}` : 'Live TV'}
      </div>
      {isFav && (
        <span
          aria-hidden="true"
          className="absolute right-3 top-3 flex h-6 w-6 items-center justify-center rounded-full bg-[#121212]/85"
        >
          <Star className="h-3.5 w-3.5 fill-[#D4AF37] text-[#D4AF37]" />
        </span>
      )}
    </button>
  );
};

interface PosterCardProps {
  item: StalkerMediaItem;
  mediaType: StalkerMediaType;
  imgUrl: string | null;
  isFav: boolean;
  focusKey: string;
  isDefault: boolean;
  onOpen: () => void;
  onLongPress: () => void;
}

const PosterCard: React.FC<PosterCardProps> = ({
  item,
  mediaType,
  imgUrl,
  isFav,
  focusKey,
  isDefault,
  onOpen,
  onLongPress,
}) => {
  const handlers = useLongPress(onOpen, onLongPress);
  return (
    <button
      type="button"
      data-focusable="true"
      data-focus-key={focusKey}
      data-focus-default={isDefault ? 'true' : undefined}
      data-card-variant={isFav ? 'gold' : undefined}
      {...handlers}
      className={`relative flex flex-col rounded-[20px] border p-2.5 text-center ${
        isFav ? 'border-[#5C4A21] bg-[#1E1E1E]' : 'border-[#2C2C2C] bg-[#1E1E1E]'
      }`}
    >
      {/* 1:1 ZenTV item_stalker_media_card: un-cropped fitCenter poster frame */}
      <div className="flex h-48 w-full items-center justify-center overflow-hidden rounded-2xl bg-[#141311] p-1.5">
        <MediaImage src={imgUrl} alt={item.name} mediaType={mediaType} fit="contain" />
      </div>
      <div className="mt-2.5 flex flex-1 flex-col justify-between px-1 pb-1">
        <div className="font-arabic line-clamp-2 min-h-[2.4rem] text-[13px] font-bold leading-snug text-[#F4F1EA]">
          {item.name}
        </div>
        {(item.year || item.rating) && (
          <div className="mt-1 flex items-center justify-center gap-1.5 text-[11px] tabular-nums text-[#9E9B93]">
            {item.year && <span>{item.year}</span>}
            {item.year && item.rating && <span aria-hidden="true">·</span>}
            {item.rating && <span className="text-[#D4AF37]">{item.rating}</span>}
          </div>
        )}
      </div>
      {isFav && (
        <span
          aria-hidden="true"
          className="absolute right-3.5 top-3.5 flex h-6 w-6 items-center justify-center rounded-full bg-[#121212]/85"
        >
          <Star className="h-3.5 w-3.5 fill-[#D4AF37] text-[#D4AF37]" />
        </span>
      )}
    </button>
  );
};

export const PortalBrowserView: React.FC<PortalBrowserViewProps> = ({
  portal,
  section,
  initialCategoryId,
  initialCategoryTitle,
  searchQuery,
  favorites,
  favoriteCategories,
  onSelectSection,
  onClearInitialCategory,
  onUpdatePortal,
  onPlayItem,
  onToggleFavorite,
  onToggleFavoriteCategory,
  onBackToHome,
}) => {
  const [categories, setCategories] = useState<StalkerCategory[]>([]);
  // null = Categories-Only screen! Entering a category sets activeCategory.
  const [activeCategory, setActiveCategory] = useState<StalkerCategory | null>(null);
  const [items, setItems] = useState<StalkerMediaItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [totalItems, setTotalItems] = useState(0);
  const [loadingCats, setLoadingCats] = useState(false);
  const [loadingItems, setLoadingItems] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Series / Season drill-down stack
  const [activeShow, setActiveShow] = useState<StalkerMediaItem | null>(null);
  const [activeSeason, setActiveSeason] = useState<StalkerMediaItem | null>(null);

  // Deep search results shown right from Categories view when user types a query
  const [crossSearchItems, setCrossSearchItems] = useState<StalkerMediaItem[]>([]);
  const [searchingAcross, setSearchingAcross] = useState(false);

  const sectionScopeKey = `portal:${portal.id}:sections`;
  const catsScopeKey = `portal:${portal.id}:${section}:cats`;
  const itemsScopeKey = `portal:${portal.id}:${section}:cat:${activeCategory?.id || 'none'}`;
  const reqIdRef = useRef(0);

  const isFavoriteItem = useCallback(
    (item: StalkerMediaItem) =>
      favorites.some(
        (f) => f.portalId === portal.id && f.item.id === item.id && f.item.mediaType === item.mediaType
      ),
    [favorites, portal.id]
  );

  const isFavoriteCategory = useCallback(
    (cat: StalkerCategory) =>
      favoriteCategories.some(
        (f) => f.portalId === portal.id && f.mediaType === cat.mediaType && f.categoryId === cat.id
      ),
    [favoriteCategories, portal.id]
  );

  // Reset drill-down when switching section
  useEffect(() => {
    setActiveShow(null);
    setActiveSeason(null);
    setCrossSearchItems([]);
    setError(null);

    if (!section) {
      setActiveCategory(null);
      setCategories([]);
      setItems([]);
      waitAndFocus({ focusKey: recallFocus(sectionScopeKey), selector: '[data-focus-default="true"]' });
      return;
    }

    if (initialCategoryId) {
      setActiveCategory({
        id: initialCategoryId,
        title: initialCategoryTitle || 'Category',
        mediaType: section,
        isAllCategory: initialCategoryId === '*',
      });
      onClearInitialCategory();
    } else {
      setActiveCategory(null);
    }

    const cacheKey = `${portal.id}:${section}`;
    const cached = categoryCache.get(cacheKey);
    if (cached && cached.length > 0) {
      setCategories(cached);
      setLoadingCats(false);
      if (!initialCategoryId) {
        waitAndFocus({ focusKey: recallFocus(catsScopeKey), selector: '[data-focus-default="true"]' });
      }
      return;
    }

    let cancelled = false;
    setLoadingCats(true);
    setCategories([]);

    fetchCategories(portal, section)
      .then((res) => {
        if (cancelled) return;
        categoryCache.set(cacheKey, res.categories);
        setCategories(res.categories);
        if (res.portal.lastToken !== portal.lastToken || res.portal.endpointUrl !== portal.endpointUrl) {
          onUpdatePortal(res.portal);
        }
        if (!initialCategoryId) {
          waitAndFocus({ focusKey: recallFocus(catsScopeKey), selector: '[data-focus-default="true"]' });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load categories.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingCats(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, portal.id]);

  // Load items (fetches up to 3 pages in parallel during search for MUCH deeper results!)
  const loadList = useCallback(
    async (targetPage: number, append: boolean, forceRefresh = false) => {
      if (!section || !activeCategory) return;
      const myReq = ++reqIdRef.current;
      const trimmedSearch = activeShow ? '' : searchQuery.trim();
      const cacheKey = `${portal.id}:${section}:${activeCategory.id}:${activeShow?.id || ''}:${activeSeason?.id || ''}`;

      if (!trimmedSearch && !append && !forceRefresh) {
        const cached = listCache.get(cacheKey);
        if (cached && cached.items.length > 0) {
          setItems(cached.items);
          setPage(cached.page);
          setHasMore(cached.hasMore);
          setTotalItems(cached.totalItems);
          setLoadingItems(false);
          waitAndFocus({ focusKey: recallFocus(itemsScopeKey), selector: '[data-focus-default="true"]' });
          return;
        }
      }

      setLoadingItems(true);
      setError(null);

      try {
        // When searching, query server AND pull up to 3 pages so results match ZenTV's deep search
        const pagesToFetch = trimmedSearch && !append && targetPage === 1 ? [1, 2, 3] : [targetPage];
        const responses = await Promise.all(
          pagesToFetch.map((p) =>
            fetchOrderedList({
              portal,
              mediaType: section,
              categoryId: activeShow ? '*' : activeCategory.id,
              page: p,
              search: trimmedSearch,
              movieId: activeShow?.movieId || activeShow?.id,
              seasonId: activeSeason?.seasonId || activeSeason?.id,
            })
          )
        );
        if (myReq !== reqIdRef.current) return;

        const seen = new Set<string>();
        const merged: StalkerMediaItem[] = [];
        for (const r of responses) {
          for (const it of r.result.items) {
            const key = `${it.id}:${it.cmd}:${it.seriesNumber || 0}`;
            if (!seen.has(key)) {
              seen.add(key);
              merged.push(it);
            }
          }
        }

        let nextItems = merged;
        if (
          activeShow &&
          activeShow.seriesNumbers &&
          activeShow.seriesNumbers.length > 0 &&
          nextItems.length === 0
        ) {
          nextItems = activeShow.seriesNumbers.map((epNum) => ({
            ...activeShow,
            id: `${activeShow.id}_ep_${epNum}`,
            kind: 'episode' as const,
            name: `Episode ${epNum}`,
            seriesNumber: epNum,
          }));
        }

        const lastRes = responses[responses.length - 1];
        const finalPage = lastRes.result.page;
        const finalHasMore = lastRes.result.hasMore;
        const finalTotal = lastRes.result.totalItems || nextItems.length;

        setItems((prev) => {
          const updated = append ? [...prev, ...nextItems] : nextItems;
          if (!trimmedSearch) {
            listCache.set(cacheKey, {
              items: updated,
              page: finalPage,
              hasMore: finalHasMore,
              totalItems: finalTotal,
            });
          }
          return updated;
        });
        setPage(finalPage);
        setHasMore(finalHasMore);
        setTotalItems(finalTotal);

        if (lastRes.portal.lastToken !== portal.lastToken || lastRes.portal.endpointUrl !== portal.endpointUrl) {
          onUpdatePortal(lastRes.portal);
        }

        if (!append) {
          waitAndFocus({ focusKey: recallFocus(itemsScopeKey), selector: '[data-focus-default="true"]' });
        }
      } catch (err) {
        if (myReq === reqIdRef.current) {
          setError(err instanceof Error ? err.message : 'Failed to load items from portal.');
        }
      } finally {
        if (myReq === reqIdRef.current) {
          setLoadingItems(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [section, activeCategory?.id, activeShow?.id, activeSeason?.id, portal.id, portal.lastToken, portal.endpointUrl, searchQuery]
  );

  useEffect(() => {
    if (!section || !activeCategory) return;
    const timer = window.setTimeout(() => {
      void loadList(1, false);
    }, searchQuery.trim() ? 260 : 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, activeCategory?.id, activeShow?.id, activeSeason?.id, searchQuery]);

  // When typing a search query on the Categories screen, ALSO query across the whole section for MORE results!
  useEffect(() => {
    if (!section || activeCategory || !searchQuery.trim()) {
      setCrossSearchItems([]);
      setSearchingAcross(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearchingAcross(true);
      try {
        const res = await Promise.all([1, 2, 3].map((p) =>
          fetchOrderedList({
            portal,
            mediaType: section,
            categoryId: '*',
            page: p,
            search: searchQuery.trim(),
          })
        ));
        if (cancelled) return;
        const seen = new Set<string>();
        const merged: StalkerMediaItem[] = [];
        for (const r of res) {
          for (const it of r.result.items) {
            const k = `${it.id}:${it.cmd}`;
            if (!seen.has(k)) {
              seen.add(k);
              merged.push(it);
            }
          }
        }
        setCrossSearchItems(filterAndRank(merged, searchQuery, (it) => it.name));
      } catch {
        if (!cancelled) setCrossSearchItems([]);
      } finally {
        if (!cancelled) setSearchingAcross(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, activeCategory?.id, searchQuery, portal.id]);

  // Apply 1:1 ZenTV SearchMatcher ranking client-side too!
  const visibleCategories = useMemo(
    () => filterAndRank(categories, searchQuery, (c) => c.title),
    [categories, searchQuery]
  );

  const visibleItems = useMemo(() => {
    if (!searchQuery.trim() || activeShow) return items;
    const localPool = listCache.get(`${portal.id}:${section}:${activeCategory?.id}::`)?.items || [];
    const seen = new Set<string>();
    const combined: StalkerMediaItem[] = [];
    for (const it of [...items, ...localPool]) {
      const k = `${it.id}:${it.cmd}:${it.seriesNumber || 0}`;
      if (!seen.has(k)) {
        seen.add(k);
        combined.push(it);
      }
    }
    return filterAndRank(combined, searchQuery, (it) => it.name);
  }, [items, searchQuery, activeShow, portal.id, section, activeCategory?.id]);

  const handleOpenCategory = useCallback(
    (cat: StalkerCategory) => {
      rememberFocus(catsScopeKey, `cat:${cat.id}`);
      setActiveShow(null);
      setActiveSeason(null);
      setActiveCategory(cat);
    },
    [catsScopeKey]
  );

  const handleItemActivate = useCallback(
    (item: StalkerMediaItem, listContext: StalkerMediaItem[]) => {
      rememberFocus(itemsScopeKey, `item:${item.id}:${item.seriesNumber || 0}`);
      if (item.kind === 'show') {
        setActiveShow(item);
        setActiveSeason(null);
        return;
      }
      if (item.kind === 'folder') {
        setActiveSeason(item);
        return;
      }
      onPlayItem(item, listContext);
    },
    [itemsScopeKey, onPlayItem]
  );

  const handleHeaderBack = useCallback(() => {
    if (activeSeason) {
      setActiveSeason(null);
      return;
    }
    if (activeShow) {
      setActiveShow(null);
      return;
    }
    if (activeCategory) {
      const prevCatKey = recallFocus(catsScopeKey) || `cat:${activeCategory.id}`;
      setActiveCategory(null);
      setItems([]);
      waitAndFocus({ focusKey: prevCatKey, selector: '[data-focus-default="true"]' });
      return;
    }
    if (section) {
      const prevSecKey = recallFocus(sectionScopeKey) || `section:${section}`;
      onSelectSection(null);
      waitAndFocus({ focusKey: prevSecKey, selector: '[data-focus-default="true"]' });
      return;
    }
    onBackToHome();
  }, [activeSeason, activeShow, activeCategory, section, catsScopeKey, sectionScopeKey, onSelectSection, onBackToHome]);

  // Expose internal back step cleanly for hardware Back key in App.tsx via custom event
  useEffect(() => {
    const onStepBack = (e: Event) => {
      if (activeSeason || activeShow || activeCategory || section) {
        e.preventDefault();
        handleHeaderBack();
      }
    };
    window.addEventListener('zentv:step-back', onStepBack);
    return () => window.removeEventListener('zentv:step-back', onStepBack);
  }, [activeSeason, activeShow, activeCategory, section, handleHeaderBack]);

  // === VIEW 1: Section Chooser (Live TV / Movies / Shows) ===
  if (!section) {
    return (
      <div className="zen-fade-in px-10 py-9">
        <div className="mb-8 flex items-center gap-4">
          <button
            type="button"
            data-focusable="true"
            data-focus-scale="subtle"
            onClick={onBackToHome}
            aria-label="Back to Home"
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#1C1A17] text-[#F4F1EA]"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div>
            <h1 className="font-display text-3xl font-bold tracking-tight text-[#F4F1EA]">
              {portal.name}
            </h1>
            <div className="mt-1 flex items-center gap-2 text-xs text-[#9E9B93]">
              <span className="font-mono">{portal.macAddress}</span>
            </div>
          </div>
        </div>

        <div className="grid max-w-5xl grid-cols-1 gap-6 md:grid-cols-3">
          {SECTION_CARDS.map((card, idx) => {
            const Icon = card.icon;
            return (
              <button
                key={card.type}
                type="button"
                data-focusable="true"
                data-focus-key={`section:${card.type}`}
                data-focus-default={idx === 0 ? 'true' : undefined}
                onClick={() => {
                  rememberFocus(sectionScopeKey, `section:${card.type}`);
                  onSelectSection(card.type);
                }}
                className="flex h-52 flex-col items-center justify-center rounded-[20px] border border-[#2C2C2C] bg-[#1E1E1E] p-7 text-center"
              >
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#141311] text-[#D4AF37]">
                  <Icon className="h-7 w-7" strokeWidth={1.8} />
                </div>
                <div className="mt-4 font-display text-xl font-bold text-[#F4F1EA]">{card.title}</div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const sectionLabel = section === 'itv' ? 'Live TV' : section === 'vod' ? 'Movies' : 'Shows';

  // === VIEW 2: Categories ONLY Screen (1:1 ZenTV flow) ===
  if (!activeCategory) {
    return (
      <div className="zen-fade-in flex h-full flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[#2B2823] px-8 py-5">
          <div className="flex min-w-0 items-center gap-4">
            <button
              type="button"
              data-focusable="true"
              data-focus-scale="subtle"
              onClick={handleHeaderBack}
              aria-label="Back"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#1C1A17] text-[#F4F1EA]"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate font-display text-2xl font-bold text-[#F4F1EA]">
                {sectionLabel}
              </h1>
              <div className="mt-0.5 flex items-center gap-2 text-xs text-[#9E9B93]">
                <span>{portal.name}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{categories.length}</span>
              </div>
            </div>
          </div>

          <button
            type="button"
            data-focusable="true"
            data-focus-scale="subtle"
            onClick={() => {
              categoryCache.delete(`${portal.id}:${section}`);
              setCategories([]);
              setLoadingCats(true);
              fetchCategories(portal, section)
                .then((res) => {
                  categoryCache.set(`${portal.id}:${section}`, res.categories);
                  setCategories(res.categories);
                  waitAndFocus({ selector: '[data-focus-default="true"]' });
                })
                .catch((err) => setError(err instanceof Error ? err.message : 'Failed to refresh categories.'))
                .finally(() => setLoadingCats(false));
            }}
            className="flex shrink-0 items-center gap-2 rounded-xl border border-[#2C2C2C] bg-[#1C1A17] px-4 py-2.5 text-sm font-medium text-[#F4F1EA]"
          >
            <RefreshCw className={`h-4 w-4 text-[#D4AF37] ${loadingCats ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        <div className="zen-scroll flex-1 px-8 py-6">
          {error && (
            <div className="mb-6 rounded-2xl border border-[#E05353]/40 bg-[#2D1818] px-5 py-4 text-sm text-[#F4B4B4]">
              {error}
            </div>
          )}

          {loadingCats && categories.length === 0 ? (
            <div className="flex h-64 flex-col items-center justify-center gap-3 text-[#9E9B93]">
              <Loader2 className="h-8 w-8 animate-spin text-[#D4AF37]" />
              <span className="text-sm">Loading categories…</span>
            </div>
          ) : (
            <>
              {visibleCategories.length > 0 && (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {visibleCategories.map((cat, idx) => (
                    <CategoryCard
                      key={cat.id}
                      category={cat}
                      isFav={isFavoriteCategory(cat)}
                      isAll={Boolean(cat.isAllCategory)}
                      focusKey={`cat:${cat.id}`}
                      isDefault={idx === 0}
                      onOpen={() => handleOpenCategory(cat)}
                      onLongPress={() => onToggleFavoriteCategory(portal, cat)}
                    />
                  ))}
                </div>
              )}

              {/* Cross-section deep search results when searching from Categories */}
              {searchQuery.trim() && (
                <div className="mt-8">
                  <div className="mb-4 flex items-center gap-2 text-sm font-semibold text-[#F4F1EA]">
                    <span>Matching {sectionLabel}</span>
                    {searchingAcross && <Loader2 className="h-4 w-4 animate-spin text-[#D4AF37]" />}
                    {!searchingAcross && (
                      <span className="text-xs font-normal text-[#9E9B93]">
                        {crossSearchItems.length} found
                      </span>
                    )}
                  </div>
                  {crossSearchItems.length > 0 && (
                    <div
                      className={
                        section === 'itv'
                          ? 'grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'
                          : 'grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6'
                      }
                    >
                      {crossSearchItems.map((item) => {
                        const imgUrl = getProxiedImageUrl(item.logoUrl, portal);
                        const fk = `search:${item.id}:${item.seriesNumber || 0}`;
                        return section === 'itv' ? (
                          <ChannelCard
                            key={fk}
                            item={item}
                            imgUrl={imgUrl}
                            isFav={isFavoriteItem(item)}
                            focusKey={fk}
                            isDefault={false}
                            onOpen={() => handleItemActivate(item, crossSearchItems)}
                            onLongPress={() => onToggleFavorite(portal, item)}
                          />
                        ) : (
                          <PosterCard
                            key={fk}
                            item={item}
                            mediaType={section}
                            imgUrl={imgUrl}
                            isFav={isFavoriteItem(item)}
                            focusKey={fk}
                            isDefault={false}
                            onOpen={() => handleItemActivate(item, crossSearchItems)}
                            onLongPress={() => onToggleFavorite(portal, item)}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {visibleCategories.length === 0 && !searchingAcross && crossSearchItems.length === 0 && (
                <div className="flex h-56 flex-col items-center justify-center rounded-2xl border border-[#2B2823] bg-[#1C1A17] text-center">
                  <p className="text-base font-semibold text-[#F4F1EA]">No results</p>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  // === VIEW 3: Inside Category (Channels / Movies / Shows / Episodes) ===
  const heading = activeSeason
    ? activeSeason.name
    : activeShow
      ? activeShow.name
      : activeCategory.title;

  return (
    <div className="zen-fade-in flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[#2B2823] px-8 py-5">
        <div className="flex min-w-0 items-center gap-4">
          <button
            type="button"
            data-focusable="true"
            data-focus-scale="subtle"
            onClick={handleHeaderBack}
            aria-label="Back"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#1C1A17] text-[#F4F1EA]"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <h1 className="truncate font-display text-xl font-bold text-[#F4F1EA]">{heading}</h1>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-[#9E9B93]">
              <span>{sectionLabel}</span>
              {totalItems > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{visibleItems.length.toLocaleString()}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          data-focusable="true"
          data-focus-scale="subtle"
          onClick={() => void loadList(1, false, true)}
          className="flex shrink-0 items-center gap-2 rounded-xl border border-[#2C2C2C] bg-[#1C1A17] px-4 py-2.5 text-sm font-medium text-[#F4F1EA]"
        >
          <RefreshCw className={`h-4 w-4 text-[#D4AF37] ${loadingItems ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      <div className="zen-scroll flex-1 px-8 py-6">
        {error && (
          <div className="mb-6 rounded-2xl border border-[#E05353]/40 bg-[#2D1818] px-5 py-4 text-sm text-[#F4B4B4]">
            {error}
          </div>
        )}

        {loadingItems && visibleItems.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center gap-3 text-[#9E9B93]">
            <Loader2 className="h-8 w-8 animate-spin text-[#D4AF37]" />
            <span className="text-sm">Loading {heading}…</span>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center rounded-2xl border border-[#2B2823] bg-[#1C1A17] text-center">
            <p className="text-base font-semibold text-[#F4F1EA]">No results</p>
          </div>
        ) : section === 'itv' ? (
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {visibleItems.map((item, idx) => (
              <ChannelCard
                key={`${item.id}_${item.cmd}`}
                item={item}
                imgUrl={getProxiedImageUrl(item.logoUrl, portal)}
                isFav={isFavoriteItem(item)}
                focusKey={`item:${item.id}:${item.seriesNumber || 0}`}
                isDefault={idx === 0}
                onOpen={() => handleItemActivate(item, visibleItems)}
                onLongPress={() => onToggleFavorite(portal, item)}
              />
            ))}
          </div>
        ) : activeShow && (activeSeason || activeShow.seriesNumbers?.length) ? (
          <div className="space-y-2.5">
            {visibleItems.map((item, idx) => (
              <button
                key={`${item.id}_${item.seriesNumber || 0}`}
                type="button"
                data-focusable="true"
                data-focus-key={`item:${item.id}:${item.seriesNumber || 0}`}
                data-focus-default={idx === 0 ? 'true' : undefined}
                data-focus-scale="subtle"
                onClick={() => handleItemActivate(item, visibleItems)}
                className="flex w-full items-center justify-between gap-4 rounded-xl border border-[#2C2C2C] bg-[#1E1E1E] px-5 py-4 text-left"
              >
                <div className="flex items-center gap-4">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#262215] text-[#D4AF37]">
                    <Play className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-base font-semibold text-[#F4F1EA]">{item.name}</div>
                    {item.year && <div className="text-xs text-[#9E9B93]">{item.year}</div>}
                  </div>
                </div>
                <span className="text-xs font-medium text-[#D4AF37]">Play</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {visibleItems.map((item, idx) => (
              <PosterCard
                key={`${item.id}_${item.cmd}`}
                item={item}
                mediaType={section}
                imgUrl={getProxiedImageUrl(item.logoUrl, portal)}
                isFav={isFavoriteItem(item)}
                focusKey={`item:${item.id}:${item.seriesNumber || 0}`}
                isDefault={idx === 0}
                onOpen={() => handleItemActivate(item, visibleItems)}
                onLongPress={() => onToggleFavorite(portal, item)}
              />
            ))}
          </div>
        )}

        {hasMore && !activeShow && (
          <div className="mt-8 flex justify-center">
            <button
              type="button"
              data-focusable="true"
              data-focus-scale="subtle"
              disabled={loadingItems}
              onClick={() => void loadList(page + 1, true)}
              className="flex items-center gap-2 rounded-xl border border-[#D4AF37] bg-[#262215] px-7 py-3 text-sm font-semibold text-[#D4AF37] disabled:opacity-50"
            >
              {loadingItems && <Loader2 className="h-4 w-4 animate-spin" />}
              Load More
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
