import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Loader2, Play, RefreshCw, Star } from 'lucide-react';
import type {
  FavoriteCategory,
  StalkerFavorite,
  StalkerMediaItem,
  StalkerPortal,
} from '../types';
import { fetchOrderedList, getProxiedImageUrl } from '../lib/api';
import { recallFocus, rememberFocus, waitAndFocus } from '../lib/dpad';
import { filterAndRank } from '../lib/searchMatcher';
import { useLongPress } from '../hooks/useLongPress';
import { MediaImage } from './MediaImage';

interface FavoritesCategoryViewProps {
  favCategory: FavoriteCategory;
  portal: StalkerPortal;
  searchQuery: string;
  favorites: StalkerFavorite[];
  onUpdatePortal: (portal: StalkerPortal) => void;
  onPlayItem: (item: StalkerMediaItem, playlist: StalkerMediaItem[]) => void;
  onToggleFavorite: (portal: StalkerPortal, item: StalkerMediaItem) => void;
  onBackToFavorites: () => void;
}

const favCatListCache = new Map<
  string,
  { items: StalkerMediaItem[]; page: number; hasMore: boolean; totalItems: number }
>();

const FavCatChannelCard: React.FC<{
  item: StalkerMediaItem;
  imgUrl: string | null;
  isFav: boolean;
  focusKey: string;
  isDefault: boolean;
  onOpen: () => void;
  onLongPress: () => void;
}> = ({ item, imgUrl, isFav, focusKey, isDefault, onOpen, onLongPress }) => {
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

const FavCatPosterCard: React.FC<{
  item: StalkerMediaItem;
  mediaType: FavoriteCategory['mediaType'];
  imgUrl: string | null;
  isFav: boolean;
  focusKey: string;
  isDefault: boolean;
  onOpen: () => void;
  onLongPress: () => void;
}> = ({ item, mediaType, imgUrl, isFav, focusKey, isDefault, onOpen, onLongPress }) => {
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

export const FavoritesCategoryView: React.FC<FavoritesCategoryViewProps> = ({
  favCategory,
  portal,
  searchQuery,
  favorites,
  onUpdatePortal,
  onPlayItem,
  onToggleFavorite,
  onBackToFavorites,
}) => {
  const [items, setItems] = useState<StalkerMediaItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [totalItems, setTotalItems] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeShow, setActiveShow] = useState<StalkerMediaItem | null>(null);
  const [activeSeason, setActiveSeason] = useState<StalkerMediaItem | null>(null);

  const reqIdRef = useRef(0);
  const scopeKey = `favcat-view:${favCategory.id}:${activeShow?.id || ''}:${activeSeason?.id || ''}`;

  const isFavoriteItem = useCallback(
    (item: StalkerMediaItem) =>
      favorites.some(
        (f) => f.portalId === portal.id && f.item.id === item.id && f.item.mediaType === item.mediaType
      ),
    [favorites, portal.id]
  );

  const loadList = useCallback(
    async (targetPage: number, append: boolean, forceRefresh = false) => {
      const myReq = ++reqIdRef.current;
      const trimmedSearch = activeShow ? '' : searchQuery.trim();
      const cacheKey = `${favCategory.id}:${activeShow?.id || ''}:${activeSeason?.id || ''}`;

      if (!trimmedSearch && !append && !forceRefresh) {
        const cached = favCatListCache.get(cacheKey);
        if (cached && cached.items.length > 0) {
          setItems(cached.items);
          setPage(cached.page);
          setHasMore(cached.hasMore);
          setTotalItems(cached.totalItems);
          setLoading(false);
          waitAndFocus({ focusKey: recallFocus(scopeKey), selector: '[data-focus-default="true"]' });
          return;
        }
      }

      setLoading(true);
      setError(null);

      try {
        const pagesToFetch = trimmedSearch && !append && targetPage === 1 ? [1, 2, 3] : [targetPage];
        const responses = await Promise.all(
          pagesToFetch.map((p) =>
            fetchOrderedList({
              portal,
              mediaType: favCategory.mediaType,
              categoryId: activeShow ? '*' : favCategory.categoryId,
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
            favCatListCache.set(cacheKey, {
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
          waitAndFocus({ focusKey: recallFocus(scopeKey), selector: '[data-focus-default="true"]' });
        }
      } catch (err) {
        if (myReq === reqIdRef.current) {
          setError(err instanceof Error ? err.message : 'Failed to load favorite category.');
        }
      } finally {
        if (myReq === reqIdRef.current) {
          setLoading(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [favCategory.id, favCategory.categoryId, favCategory.mediaType, portal.id, portal.lastToken, portal.endpointUrl, activeShow?.id, activeSeason?.id, searchQuery]
  );

  useEffect(() => {
    setActiveShow(null);
    setActiveSeason(null);
  }, [favCategory.id]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadList(1, false);
    }, searchQuery.trim() ? 240 : 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [favCategory.id, activeShow?.id, activeSeason?.id, searchQuery]);

  const visibleItems = useMemo(() => {
    if (!searchQuery.trim() || activeShow) return items;
    const localPool = favCatListCache.get(`${favCategory.id}::`)?.items || [];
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
  }, [items, searchQuery, activeShow, favCategory.id]);

  const handleBack = useCallback(() => {
    if (activeSeason) {
      setActiveSeason(null);
      return;
    }
    if (activeShow) {
      setActiveShow(null);
      return;
    }
    onBackToFavorites();
  }, [activeSeason, activeShow, onBackToFavorites]);

  useEffect(() => {
    const onFavCatBack = (e: Event) => {
      e.preventDefault();
      handleBack();
    };
    window.addEventListener('zentv:favcat-back', onFavCatBack);
    return () => window.removeEventListener('zentv:favcat-back', onFavCatBack);
  }, [handleBack]);

  const handleActivate = useCallback(
    (item: StalkerMediaItem, listContext: StalkerMediaItem[]) => {
      rememberFocus(scopeKey, `favcat-item:${item.id}:${item.seriesNumber || 0}`);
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
    [scopeKey, onPlayItem]
  );

  const heading = activeSeason
    ? activeSeason.name
    : activeShow
      ? activeShow.name
      : favCategory.title;

  return (
    <div className="zen-fade-in flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[#2B2823] px-8 py-5">
        <div className="flex min-w-0 items-center gap-4">
          <button
            type="button"
            data-focusable="true"
            data-focus-scale="subtle"
            onClick={handleBack}
            aria-label="Back to Favorites"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#1C1A17] text-[#F4F1EA]"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <h1 className="font-arabic truncate font-display text-xl font-bold text-[#F4F1EA]">
              {heading}
            </h1>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-[#9E9B93]">
              <span>Favorites</span>
              <span aria-hidden="true">·</span>
              <span className="truncate">{favCategory.portalName}</span>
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
          <RefreshCw className={`h-4 w-4 text-[#D4AF37] ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      <div className="zen-scroll flex-1 px-8 py-6">
        {error && (
          <div className="mb-6 rounded-2xl border border-[#E05353]/40 bg-[#2D1818] px-5 py-4 text-sm text-[#F4B4B4]">
            {error}
          </div>
        )}

        {loading && visibleItems.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center gap-3 text-[#9E9B93]">
            <Loader2 className="h-8 w-8 animate-spin text-[#D4AF37]" />
            <span className="text-sm">Loading {heading}…</span>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center rounded-2xl border border-[#2B2823] bg-[#1C1A17] text-center">
            <p className="text-base font-semibold text-[#F4F1EA]">No results</p>
          </div>
        ) : favCategory.mediaType === 'itv' ? (
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {visibleItems.map((item, idx) => (
              <FavCatChannelCard
                key={`${item.id}_${item.cmd}`}
                item={item}
                imgUrl={getProxiedImageUrl(item.logoUrl, portal)}
                isFav={isFavoriteItem(item)}
                focusKey={`favcat-item:${item.id}:${item.seriesNumber || 0}`}
                isDefault={idx === 0}
                onOpen={() => handleActivate(item, visibleItems)}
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
                data-focus-key={`favcat-item:${item.id}:${item.seriesNumber || 0}`}
                data-focus-default={idx === 0 ? 'true' : undefined}
                data-focus-scale="subtle"
                onClick={() => handleActivate(item, visibleItems)}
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
              <FavCatPosterCard
                key={`${item.id}_${item.cmd}`}
                item={item}
                mediaType={favCategory.mediaType}
                imgUrl={getProxiedImageUrl(item.logoUrl, portal)}
                isFav={isFavoriteItem(item)}
                focusKey={`favcat-item:${item.id}:${item.seriesNumber || 0}`}
                isDefault={idx === 0}
                onOpen={() => handleActivate(item, visibleItems)}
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
              disabled={loading}
              onClick={() => void loadList(page + 1, true)}
              className="flex items-center gap-2 rounded-xl border border-[#D4AF37] bg-[#262215] px-7 py-3 text-sm font-semibold text-[#D4AF37] disabled:opacity-50"
            >
              {loading && <Loader2 className="h-4 w-4 animate-spin" />}
              Load More
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
