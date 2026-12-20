import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Clapperboard,
  Film,
  Loader2,
  Play,
  RefreshCw,
  Star,
  Tv,
} from 'lucide-react';
import type {
  AppSettings,
  StalkerCategory,
  StalkerFavorite,
  StalkerMediaItem,
  StalkerMediaType,
  StalkerPortal,
} from '../types';
import { fetchCategories, fetchOrderedList, getProxiedImageUrl } from '../lib/api';
import { focusFirstInScope } from '../lib/dpad';
import { MediaImage } from './MediaImage';

interface PortalBrowserViewProps {
  portal: StalkerPortal;
  section: StalkerMediaType | null;
  searchQuery: string;
  settings: AppSettings;
  favorites: StalkerFavorite[];
  onSelectSection: (section: StalkerMediaType | null) => void;
  onUpdatePortal: (portal: StalkerPortal) => void;
  onPlayItem: (item: StalkerMediaItem, playlist: StalkerMediaItem[]) => void;
  onToggleFavorite: (portal: StalkerPortal, item: StalkerMediaItem) => void;
  onBackToHome: () => void;
}

const SECTION_CARDS: Array<{
  type: StalkerMediaType;
  title: string;
  subtitle: string;
  icon: typeof Tv;
}> = [
  { type: 'itv', title: 'Live TV', subtitle: 'TV Channels', icon: Tv },
  { type: 'vod', title: 'Movies', subtitle: 'VOD Library', icon: Film },
  { type: 'series', title: 'Shows', subtitle: 'TV Series', icon: Clapperboard },
];

export const PortalBrowserView: React.FC<PortalBrowserViewProps> = ({
  portal,
  section,
  searchQuery,
  settings,
  favorites,
  onSelectSection,
  onUpdatePortal,
  onPlayItem,
  onToggleFavorite,
  onBackToHome,
}) => {
  const [categories, setCategories] = useState<StalkerCategory[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>('*');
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

  const isFavorite = useCallback(
    (item: StalkerMediaItem) =>
      favorites.some(
        (f) => f.portalId === portal.id && f.item.id === item.id && f.item.mediaType === item.mediaType
      ),
    [favorites, portal.id]
  );

  // Reset drill-down when switching section
  useEffect(() => {
    setActiveShow(null);
    setActiveSeason(null);
    setSelectedCategory('*');
    setCategories([]);
    setItems([]);
    setPage(1);
    setHasMore(false);
    setError(null);
    window.setTimeout(() => focusFirstInScope(), 50);
  }, [section, portal.id]);

  // Load categories for the selected section
  useEffect(() => {
    if (!section) return;
    let cancelled = false;
    setLoadingCats(true);
    setError(null);

    const run = async () => {
      try {
        const res = await fetchCategories(portal, section, settings);
        if (cancelled) return;
        setCategories(res.categories);
        if (res.portal.lastToken !== portal.lastToken || res.portal.endpointUrl !== portal.endpointUrl) {
          onUpdatePortal(res.portal);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load categories.');
        }
      } finally {
        if (!cancelled) setLoadingCats(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, portal.id]);

  const loadList = useCallback(
    async (targetPage: number, append: boolean) => {
      if (!section) return;
      setLoadingItems(true);
      setError(null);

      try {
        const res = await fetchOrderedList(
          {
            portal,
            mediaType: section,
            categoryId: activeShow ? '*' : selectedCategory,
            page: targetPage,
            search: activeShow ? '' : searchQuery,
            movieId: activeShow?.movieId || activeShow?.id,
            seasonId: activeSeason?.seasonId || activeSeason?.id,
          },
          settings
        );

        let nextItems = res.result.items;
        // Expand inline series episode arrays when Stalker returns numeric series[] inside a movie/season object
        if (activeShow && activeShow.seriesNumbers && activeShow.seriesNumbers.length > 0 && nextItems.length === 0) {
          nextItems = activeShow.seriesNumbers.map((epNum) => ({
            ...activeShow,
            id: `${activeShow.id}_ep_${epNum}`,
            kind: 'episode' as const,
            name: `Episode ${epNum}`,
            seriesNumber: epNum,
          }));
        }

        setItems((prev) => (append ? [...prev, ...nextItems] : nextItems));
        setPage(res.result.page);
        setHasMore(res.result.hasMore);
        setTotalItems(res.result.totalItems || nextItems.length);
        if (res.portal.lastToken !== portal.lastToken || res.portal.endpointUrl !== portal.endpointUrl) {
          onUpdatePortal(res.portal);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load items from portal.');
      } finally {
        setLoadingItems(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [section, portal.id, portal.lastToken, portal.endpointUrl, selectedCategory, searchQuery, activeShow, activeSeason, settings]
  );

  useEffect(() => {
    if (!section) return;
    const timer = window.setTimeout(() => {
      void loadList(1, false);
    }, searchQuery ? 300 : 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, selectedCategory, searchQuery, activeShow?.id, activeSeason?.id]);

  const handleItemActivate = (item: StalkerMediaItem) => {
    if (item.kind === 'show') {
      if (item.seriesNumbers && item.seriesNumbers.length > 0 && !item.hasFiles) {
        setActiveShow(item);
        setActiveSeason(null);
      } else {
        setActiveShow(item);
        setActiveSeason(null);
      }
      return;
    }
    if (item.kind === 'folder') {
      setActiveSeason(item);
      return;
    }
    onPlayItem(item, items);
  };

  const handleHeaderBack = () => {
    if (activeSeason) {
      setActiveSeason(null);
    } else if (activeShow) {
      setActiveShow(null);
    } else if (section) {
      onSelectSection(null);
    } else {
      onBackToHome();
    }
  };

  // Section chooser view (Live TV / Movies / Shows)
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
              <span aria-hidden="true">·</span>
              <span>{portal.stbModel}</span>
            </div>
          </div>
        </div>

        <div className="grid max-w-5xl grid-cols-1 gap-6 md:grid-cols-3">
          {SECTION_CARDS.map((card) => {
            const Icon = card.icon;
            return (
              <button
                key={card.type}
                type="button"
                data-focusable="true"
                onClick={() => onSelectSection(card.type)}
                className="group flex h-56 flex-col items-start justify-between rounded-2xl border border-[#2B2823] bg-[#1C1A17] p-7 text-left hover:bg-[#24211C]"
              >
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#D4AF37]/30 bg-[#262215] text-[#D4AF37]">
                  <Icon className="h-7 w-7" strokeWidth={1.8} />
                </div>
                <div>
                  <div className="font-display text-2xl font-bold text-[#F4F1EA]">{card.title}</div>
                  <div className="mt-1 text-sm text-[#9E9B93]">{card.subtitle}</div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const sectionLabel =
    section === 'itv' ? 'Live TV' : section === 'vod' ? 'Movies' : 'Shows';
  const heading = activeSeason
    ? activeSeason.name
    : activeShow
      ? activeShow.name
      : `${portal.name} · ${sectionLabel}`;

  return (
    <div className="zen-fade-in flex h-full flex-col overflow-hidden">
      {/* Header */}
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
                  <span className="tabular-nums">{totalItems.toLocaleString()} items</span>
                </>
              )}
              {searchQuery.trim() && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#D4AF37]">Filter: &ldquo;{searchQuery.trim()}&rdquo;</span>
                </>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          data-focusable="true"
          data-focus-scale="subtle"
          onClick={() => void loadList(1, false)}
          className="flex shrink-0 items-center gap-2 rounded-xl border border-[#2C2C2C] bg-[#1C1A17] px-4 py-2.5 text-sm font-medium text-[#F4F1EA]"
        >
          <RefreshCw className={`h-4 w-4 text-[#D4AF37] ${loadingItems ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Category Strip (hidden during Show/Season drill-down) */}
      {!activeShow && (
        <div className="zen-no-scrollbar flex shrink-0 items-center gap-2 overflow-x-auto border-b border-[#2B2823] bg-[#161512] px-8 py-3">
          {loadingCats ? (
            <div className="flex items-center gap-2 py-1 text-xs text-[#9E9B93]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D4AF37]" />
              Loading categories…
            </div>
          ) : (
            categories.map((cat) => {
              const active = selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  data-focusable="true"
                  data-focus-scale="subtle"
                  onClick={() => setSelectedCategory(cat.id)}
                  className={`shrink-0 rounded-xl border px-4 py-2 text-sm font-medium whitespace-nowrap ${
                    active
                      ? 'border-[#D4AF37] bg-[#262215] text-[#D4AF37]'
                      : 'border-[#2C2C2C] bg-[#1C1A17] text-[#9E9B93] hover:text-[#F4F1EA]'
                  }`}
                >
                  {cat.title}
                </button>
              );
            })
          )}
        </div>
      )}

      {/* Main Scrollable Grid */}
      <div className="zen-scroll flex-1 px-8 py-6">
        {error && (
          <div className="mb-6 rounded-2xl border border-[#E05353]/40 bg-[#2D1818] px-5 py-4 text-sm text-[#F4B4B4]">
            {error}
          </div>
        )}

        {loadingItems && items.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center gap-3 text-[#9E9B93]">
            <Loader2 className="h-8 w-8 animate-spin text-[#D4AF37]" />
            <span className="text-sm">Loading {sectionLabel.toLowerCase()}…</span>
          </div>
        ) : items.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center rounded-2xl border border-[#2B2823] bg-[#1C1A17] text-center">
            <p className="text-base font-semibold text-[#F4F1EA]">No items found</p>
            <p className="mt-1 text-sm text-[#9E9B93]">
              Try another category or clear your search filter.
            </p>
          </div>
        ) : section === 'itv' ? (
          /* Live TV Channel Cards */
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {items.map((item) => {
              const fav = isFavorite(item);
              const imgUrl = getProxiedImageUrl(item.logoUrl, portal, settings);
              return (
                <div
                  key={`${item.id}_${item.cmd}`}
                  className="relative flex flex-col overflow-hidden rounded-2xl border border-[#2B2823] bg-[#1E1E1E]"
                >
                  <button
                    type="button"
                    data-focusable="true"
                    data-focus-scale="subtle"
                    onClick={() => handleItemActivate(item)}
                    className="flex h-full flex-col p-4 text-left"
                  >
                    <div className="mb-3 flex h-24 w-full items-center justify-center overflow-hidden rounded-xl bg-[#141311] p-3">
                      <MediaImage src={imgUrl} alt={item.name} mediaType="itv" fit="contain" />
                    </div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-arabic truncate text-sm font-semibold text-[#F4F1EA]">
                          {item.name}
                        </div>
                        <div className="mt-0.5 text-xs tabular-nums text-[#7A7872]">
                          {item.number ? `CH ${item.number}` : 'Live TV'}
                        </div>
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    data-focusable="true"
                    data-focus-scale="subtle"
                    onClick={() => onToggleFavorite(portal, item)}
                    aria-label={fav ? 'Remove favorite' : 'Add favorite'}
                    className="absolute right-2.5 top-2.5 flex h-8 w-8 items-center justify-center rounded-lg border border-[#2C2C2C] bg-[#121212]/80 text-[#9E9B93]"
                  >
                    <Star
                      className={`h-4 w-4 ${fav ? 'fill-[#D4AF37] text-[#D4AF37]' : ''}`}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        ) : activeShow && (activeSeason || activeShow.seriesNumbers?.length) ? (
          /* Episode List */
          <div className="space-y-2.5">
            {items.map((item) => (
              <button
                key={`${item.id}_${item.seriesNumber || 0}`}
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={() => handleItemActivate(item)}
                className="flex w-full items-center justify-between gap-4 rounded-xl border border-[#2B2823] bg-[#1C1A17] px-5 py-4 text-left hover:bg-[#24211C]"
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
          /* Movies / Shows / Seasons Poster Grid */
          <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {items.map((item) => {
              const fav = isFavorite(item);
              const imgUrl = getProxiedImageUrl(item.logoUrl, portal, settings);
              return (
                <div
                  key={`${item.id}_${item.cmd}`}
                  className="relative flex flex-col overflow-hidden rounded-2xl border border-[#2B2823] bg-[#1E1E1E]"
                >
                  <button
                    type="button"
                    data-focusable="true"
                    data-focus-scale="subtle"
                    onClick={() => handleItemActivate(item)}
                    className="flex h-full flex-col text-left"
                  >
                    <div className="aspect-[2/3] w-full overflow-hidden bg-[#141311]">
                      <MediaImage src={imgUrl} alt={item.name} mediaType={section} fit="cover" />
                    </div>
                    <div className="flex flex-1 flex-col justify-between p-3.5">
                      <div className="font-arabic line-clamp-2 text-sm font-semibold leading-snug text-[#F4F1EA]">
                        {item.name}
                      </div>
                      {(item.year || item.rating) && (
                        <div className="mt-1.5 flex items-center gap-1.5 text-xs tabular-nums text-[#9E9B93]">
                          {item.year && <span>{item.year}</span>}
                          {item.year && item.rating && <span aria-hidden="true">·</span>}
                          {item.rating && <span className="text-[#D4AF37]">{item.rating}</span>}
                        </div>
                      )}
                    </div>
                  </button>
                  <button
                    type="button"
                    data-focusable="true"
                    data-focus-scale="subtle"
                    onClick={() => onToggleFavorite(portal, item)}
                    aria-label={fav ? 'Remove favorite' : 'Add favorite'}
                    className="absolute right-2.5 top-2.5 flex h-8 w-8 items-center justify-center rounded-lg border border-[#2C2C2C] bg-[#121212]/80 text-[#9E9B93]"
                  >
                    <Star
                      className={`h-4 w-4 ${fav ? 'fill-[#D4AF37] text-[#D4AF37]' : ''}`}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {hasMore && (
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
