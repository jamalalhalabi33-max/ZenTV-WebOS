import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Folder,
  Heart,
  Home,
  Pencil,
  Plus,
  Search,
  Server,
  Settings,
  Star,
  Trash2,
} from 'lucide-react';
import type {
  AppSettings,
  FavoriteCategory,
  PlayerEngine,
  StalkerCategory,
  StalkerFavorite,
  StalkerMediaItem,
  StalkerMediaType,
  StalkerPortal,
} from './types';
import { ensureWebOsProxyService, getProxiedImageUrl } from './lib/api';
import {
  getDirectionFromEvent,
  isBackEvent,
  moveSpatialFocus,
  recallFocus,
  rememberFocus,
  setSpatialFocus,
  waitAndFocus,
} from './lib/dpad';
import { filterAndRank } from './lib/searchMatcher';
import {
  loadFavoriteCategories,
  loadFavorites,
  loadPortals,
  loadSettings,
  saveFavoriteCategories,
  saveFavorites,
  savePortals,
  saveSettings,
} from './lib/storage';
import { useLongPress } from './hooks/useLongPress';
import { AddPortalModal } from './components/AddPortalModal';
import { FavoritesCategoryView } from './components/FavoritesCategoryView';
import { MatchesIcon } from './components/MatchesIcon';
import { MatchesView } from './components/MatchesView';
import { MediaImage } from './components/MediaImage';
import { PortalBrowserView } from './components/PortalBrowserView';
import { SettingsView } from './components/SettingsView';
import { VideoPlayerModal } from './components/VideoPlayerModal';

type NavTab = 'home' | 'matches' | 'favorites' | 'settings';
type PlaybackOrigin = 'favorites' | 'favorites-cat' | 'matches' | 'portal';

interface FavItemCardProps {
  fav: StalkerFavorite;
  imgUrl: string | null;
  isDefault: boolean;
  onOpen: () => void;
  onRemove: () => void;
}

const FavItemCard: React.FC<FavItemCardProps> = ({ fav, imgUrl, isDefault, onOpen, onRemove }) => {
  const handlers = useLongPress(onOpen, onRemove);
  return (
    <button
      type="button"
      data-focusable="true"
      data-focus-key={`favitem:${fav.id}`}
      data-focus-default={isDefault ? 'true' : undefined}
      data-card-variant="gold"
      {...handlers}
      className="relative flex flex-col overflow-hidden rounded-[20px] border border-[#5C4A21] bg-[#1E1E1E] p-3.5 text-left"
    >
      <div className="mb-3 flex h-28 w-full items-center justify-center overflow-hidden rounded-2xl bg-[#141311] p-2">
        <MediaImage src={imgUrl} alt={fav.item.name} mediaType={fav.mediaType} fit="contain" />
      </div>
      <div className="font-arabic line-clamp-2 text-center text-sm font-bold text-[#F4F1EA]">
        {fav.item.name}
      </div>
      <div className="mt-1 flex items-center justify-center gap-1.5 text-[11px] text-[#9E9B93]">
        <span className="truncate">{fav.portalName}</span>
        <span aria-hidden="true">·</span>
        <span>{fav.mediaType === 'itv' ? 'Live' : fav.mediaType === 'vod' ? 'Movie' : 'Show'}</span>
      </div>
      <span
        aria-hidden="true"
        className="absolute right-3 top-3 flex h-6 w-6 items-center justify-center rounded-full bg-[#121212]/85"
      >
        <Star className="h-3.5 w-3.5 fill-[#D4AF37] text-[#D4AF37]" />
      </span>
    </button>
  );
};

interface FavCatCardProps {
  favCat: FavoriteCategory;
  isDefault: boolean;
  onOpen: () => void;
  onRemove: () => void;
}

const FavCatCard: React.FC<FavCatCardProps> = ({ favCat, isDefault, onOpen, onRemove }) => {
  const handlers = useLongPress(onOpen, onRemove);
  return (
    <button
      type="button"
      data-focusable="true"
      data-focus-key={`favcat:${favCat.id}`}
      data-focus-default={isDefault ? 'true' : undefined}
      data-card-variant="gold"
      {...handlers}
      className="flex min-h-[72px] w-full items-center gap-3.5 rounded-xl border border-[#5C4A21] bg-gradient-to-br from-[#241F14] to-[#1B1915] px-4 py-3.5 text-left"
    >
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#141311]">
        <Folder className="h-4 w-4 text-[#D4AF37]" strokeWidth={2} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="font-arabic truncate text-sm font-bold text-[#F4F1EA]">{favCat.title}</div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#9E9B93]">
          <span className="truncate">{favCat.portalName}</span>
          <span aria-hidden="true">·</span>
          <span>
            {favCat.mediaType === 'itv' ? 'Live TV' : favCat.mediaType === 'vod' ? 'Movies' : 'Shows'}
          </span>
        </div>
      </div>
      <Star aria-hidden="true" className="h-4 w-4 shrink-0 fill-[#D4AF37] text-[#D4AF37]" />
    </button>
  );
};

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [portals, setPortals] = useState<StalkerPortal[]>(() => loadPortals());
  const [favorites, setFavorites] = useState<StalkerFavorite[]>(() => loadFavorites());
  const [favoriteCategories, setFavoriteCategories] = useState<FavoriteCategory[]>(() =>
    loadFavoriteCategories()
  );

  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [searchQuery, setSearchQuery] = useState('');

  // Portal browsing state (strictly isolated from Favorites & Matches)
  const [activePortalId, setActivePortalId] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<StalkerMediaType | null>(null);
  const [activeFavCategoryId, setActiveFavCategoryId] = useState<string | null>(null);

  // Add/Edit modal state
  const [portalModalOpen, setPortalModalOpen] = useState(false);
  const [editingPortal, setEditingPortal] = useState<StalkerPortal | null>(null);

  // Active playback state with strict origin tracking so exit NEVER leaks into Stalker Portal
  const [playback, setPlayback] = useState<{
    portal: StalkerPortal;
    item: StalkerMediaItem;
    playlist: StalkerMediaItem[];
    origin: PlaybackOrigin;
    originFocusKey?: string;
  } | null>(null);
  const [matchModalOpen, setMatchModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);

  // Toast notification for long-press favorites
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2000);
  }, []);

  const activePortal = portals.find((p) => p.id === activePortalId) || null;
  const activeFavCategory = favoriteCategories.find((c) => c.id === activeFavCategoryId) || null;
  const activeFavCatPortal = activeFavCategory
    ? portals.find((p) => p.id === activeFavCategory.portalId) || null
    : null;

  // Boot webOS bundled StalkerHek proxy service & set safe initial focus (NEVER search input!)
  useEffect(() => {
    void ensureWebOsProxyService();
    waitAndFocus({ selector: 'main [data-focus-default="true"]', timeoutMs: 800 });
  }, []);

  const handleSettingsChange = useCallback((next: AppSettings) => {
    setSettings(next);
    saveSettings(next);
  }, []);

  const handleSavePortal = useCallback((saved: StalkerPortal) => {
    setPortals((prev) => {
      const idx = prev.findIndex((p) => p.id === saved.id);
      const next = idx >= 0 ? prev.map((p) => (p.id === saved.id ? saved : p)) : [saved, ...prev];
      savePortals(next);
      return next;
    });
  }, []);

  const handleDeletePortal = useCallback(
    (portalId: string) => {
      setPortals((prev) => {
        const next = prev.filter((p) => p.id !== portalId);
        savePortals(next);
        return next;
      });
      setFavorites((prev) => {
        const next = prev.filter((f) => f.portalId !== portalId);
        saveFavorites(next);
        return next;
      });
      setFavoriteCategories((prev) => {
        const next = prev.filter((c) => c.portalId !== portalId);
        saveFavoriteCategories(next);
        return next;
      });
      if (activePortalId === portalId) {
        setActivePortalId(null);
        setActiveSection(null);
      }
      if (activeFavCategory?.portalId === portalId) {
        setActiveFavCategoryId(null);
      }
      showToast('Portal removed');
    },
    [activePortalId, activeFavCategory, showToast]
  );

  const handleToggleFavorite = useCallback(
    (portal: StalkerPortal, item: StalkerMediaItem) => {
      setFavorites((prev) => {
        const exists = prev.some(
          (f) =>
            f.portalId === portal.id && f.item.id === item.id && f.item.mediaType === item.mediaType
        );
        const next = exists
          ? prev.filter(
              (f) =>
                !(
                  f.portalId === portal.id &&
                  f.item.id === item.id &&
                  f.item.mediaType === item.mediaType
                )
            )
          : [
              {
                id: `${portal.id}_${item.mediaType}_${item.id}`,
                portalId: portal.id,
                portalName: portal.name,
                mediaType: item.mediaType,
                item,
                createdAt: Date.now(),
              },
              ...prev,
            ];
        saveFavorites(next);
        showToast(exists ? `Removed ${item.name}` : `Added ${item.name} to Favorites`);
        return next;
      });
    },
    [showToast]
  );

  const handleToggleFavoriteCategory = useCallback(
    (portal: StalkerPortal, category: StalkerCategory) => {
      if (category.isAllCategory) return;
      setFavoriteCategories((prev) => {
        const exists = prev.some(
          (c) =>
            c.portalId === portal.id &&
            c.mediaType === category.mediaType &&
            c.categoryId === category.id
        );
        const next = exists
          ? prev.filter(
              (c) =>
                !(
                  c.portalId === portal.id &&
                  c.mediaType === category.mediaType &&
                  c.categoryId === category.id
                )
            )
          : [
              {
                id: `${portal.id}_${category.mediaType}_${category.id}`,
                portalId: portal.id,
                portalName: portal.name,
                mediaType: category.mediaType,
                categoryId: category.id,
                title: category.title,
                createdAt: Date.now(),
              },
              ...prev,
            ];
        if (exists && activeFavCategoryId === `${portal.id}_${category.mediaType}_${category.id}`) {
          setActiveFavCategoryId(null);
        }
        saveFavoriteCategories(next);
        showToast(
          exists ? `Removed ${category.title}` : `Saved ${category.title} to Favorites`
        );
        return next;
      });
    },
    [activeFavCategoryId, showToast]
  );

  const handleSwitchEngine = useCallback(
    (engine: PlayerEngine) => {
      handleSettingsChange({ ...settings, playerEngine: engine });
    },
    [settings, handleSettingsChange]
  );

  const handleClosePlayer = useCallback(() => {
    const closing = playback;
    setPlayback(null);
    if (!closing) return;

    if (closing.origin === 'favorites') {
      setActivePortalId(null);
      setActiveSection(null);
      setActiveFavCategoryId(null);
      setActiveTab('favorites');
      const switchedFavKey = `favitem:${closing.portal.id}_${closing.item.mediaType}_${closing.item.id}`;
      waitAndFocus({
        focusKey: switchedFavKey,
        selector: `[data-focus-key="${closing.originFocusKey || ''}"], main [data-focus-default="true"]`,
      });
      return;
    }

    if (closing.origin === 'favorites-cat') {
      setActivePortalId(null);
      setActiveSection(null);
      setActiveTab('favorites');
      const switchedCatItemKey = `favcat-item:${closing.item.id}:${closing.item.seriesNumber || 0}`;
      waitAndFocus({
        focusKey: switchedCatItemKey,
        selector: `[data-focus-key="${closing.originFocusKey || ''}"], main [data-focus-default="true"]`,
      });
      return;
    }

    if (closing.origin === 'matches') {
      setActivePortalId(null);
      setActiveSection(null);
      setActiveFavCategoryId(null);
      setActiveTab('matches');
      waitAndFocus({
        focusKey: closing.originFocusKey || recallFocus('matches'),
        selector: 'main [data-focus-default="true"]',
      });
      return;
    }

    const exactKey = `item:${closing.item.id}:${closing.item.seriesNumber || 0}`;
    waitAndFocus({
      focusKey: exactKey,
      selector: `[data-focus-key="${closing.originFocusKey || ''}"], main [data-focus-default="true"]`,
    });
  }, [playback]);

  // Global LG webOS TV D-pad & Back button controller
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (playback || matchModalOpen) return;

      const target = e.target as HTMLElement | null;
      const isTextInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');

      if (isBackEvent(e)) {
        if (settingsModalOpen) return;
        e.preventDefault();
        if (portalModalOpen) {
          setPortalModalOpen(false);
          setEditingPortal(null);
          waitAndFocus({ focusKey: recallFocus('home'), selector: 'main [data-focus-default="true"]' });
          return;
        }
        if (activePortal) {
          // Let PortalBrowserView step back through Season -> Show -> Category -> Section
          const stepEvt = new CustomEvent('zentv:step-back', { cancelable: true });
          window.dispatchEvent(stepEvt);
          if (stepEvt.defaultPrevented) return;
          const prevPortal = recallFocus('home') || `portal:${activePortal.id}`;
          setActivePortalId(null);
          setActiveSection(null);
          waitAndFocus({ focusKey: prevPortal, selector: 'main [data-focus-default="true"]' });
          return;
        }
        if (activeTab === 'favorites' && activeFavCategory && activeFavCatPortal) {
          // Let FavoritesCategoryView step back through Season -> Show -> Favorites root
          const favCatEvt = new CustomEvent('zentv:favcat-back', { cancelable: true });
          window.dispatchEvent(favCatEvt);
          if (favCatEvt.defaultPrevented) return;
          const prevFavCat = `favcat:${activeFavCategory.id}`;
          setActiveFavCategoryId(null);
          waitAndFocus({ focusKey: prevFavCat, selector: 'main [data-focus-default="true"]' });
          return;
        }
        if (activeTab !== 'home') {
          setActiveFavCategoryId(null);
          setActiveTab('home');
          waitAndFocus({ focusKey: recallFocus('home'), selector: 'main [data-focus-default="true"]' });
        }
        return;
      }

      const dir = getDirectionFromEvent(e);
      if (dir) {
        if (isTextInput && (dir === 'left' || dir === 'right')) {
          return;
        }
        e.preventDefault();
        moveSpatialFocus(dir);
      }
    };

    const onPointerOver = (e: PointerEvent) => {
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-focusable="true"]');
      if (el) {
        setSpatialFocus(el, false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerover', onPointerOver);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerover', onPointerOver);
    };
  }, [playback, matchModalOpen, settingsModalOpen, portalModalOpen, activePortal, activeTab, activeFavCategory, activeFavCatPortal]);

  // Rank portals, favorites, and favorite categories with ZenTV SearchMatcher
  const filteredPortals = useMemo(
    () => filterAndRank(portals, searchQuery, (p) => `${p.name} ${p.portalUrl} ${p.macAddress}`),
    [portals, searchQuery]
  );

  const filteredFavorites = useMemo(
    () => filterAndRank(favorites, searchQuery, (f) => `${f.item.name} ${f.portalName}`),
    [favorites, searchQuery]
  );

  const filteredFavCats = useMemo(
    () => filterAndRank(favoriteCategories, searchQuery, (c) => `${c.title} ${c.portalName}`),
    [favoriteCategories, searchQuery]
  );

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  }> = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'matches', label: 'Matches', icon: MatchesIcon },
    { id: 'favorites', label: 'Favorites', icon: Heart },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#121212] text-[#F4F1EA]">
      {/* Authentic ZenTV Obsidian Gold Left Navigation Rail */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-[#2B2823] bg-[#1C1A17] px-5 py-7">
        <div className="mb-7 flex items-center px-2">
          <img
            src="./brand/zentv-logo.png"
            alt="ZenTV"
            className="h-11 w-auto select-none object-contain"
            draggable={false}
          />
        </div>

        {/* Search Rail Input (marked data-sidebar-search so auto-focus NEVER snaps here!) */}
        <div className="relative mb-6">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#D4AF37]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search…"
            data-focusable="true"
            data-sidebar-search="true"
            className="w-full rounded-xl border border-[#2B2823] bg-[#131210] py-2.5 pl-10 pr-3 text-sm text-[#F4F1EA] placeholder-[#7A7872]"
          />
        </div>

        <nav className="flex flex-1 flex-col gap-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id && !activePortal;
            return (
              <button
                key={item.id}
                type="button"
                data-focusable="true"
                data-focus-key={`nav:${item.id}`}
                data-focus-scale="subtle"
                onClick={() => {
                  setActiveTab(item.id);
                  setActivePortalId(null);
                  setActiveSection(null);
                  setActiveFavCategoryId(null);
                  waitAndFocus({ selector: 'main [data-focus-default="true"]', timeoutMs: 800 });
                }}
                className={`flex items-center gap-3.5 rounded-2xl border px-4 py-3.5 text-left text-base font-medium whitespace-nowrap ${
                  active
                    ? 'border-[#D4AF37] bg-[#262215] text-[#F4F1EA]'
                    : 'border-transparent bg-transparent text-[#9E9B93] hover:bg-[#23201B] hover:text-[#F4F1EA]'
                }`}
              >
                <Icon
                  className={`h-5 w-5 shrink-0 ${active ? 'text-[#D4AF37]' : 'text-[#9E9B93]'}`}
                  strokeWidth={2}
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Main Content Canvas */}
      <main className="zen-scroll relative flex-1 overflow-x-hidden bg-[#121212]">
        {activePortal ? (
          <PortalBrowserView
            portal={activePortal}
            section={activeSection}
            searchQuery={searchQuery}
            favorites={favorites}
            favoriteCategories={favoriteCategories}
            onSelectSection={setActiveSection}
            onClearInitialCategory={() => {}}
            onUpdatePortal={handleSavePortal}
            onPlayItem={(item, playlist) =>
              setPlayback({
                portal: activePortal,
                item,
                playlist,
                origin: 'portal',
                originFocusKey: `item:${item.id}:${item.seriesNumber || 0}`,
              })
            }
            onToggleFavorite={handleToggleFavorite}
            onToggleFavoriteCategory={handleToggleFavoriteCategory}
            onBackToHome={() => {
              const prevPortal = recallFocus('home') || `portal:${activePortal.id}`;
              setActivePortalId(null);
              setActiveSection(null);
              waitAndFocus({ focusKey: prevPortal, selector: 'main [data-focus-default="true"]' });
            }}
          />
        ) : activeTab === 'matches' ? (
          <MatchesView
            searchQuery={searchQuery}
            settings={settings}
            portals={portals}
            favoriteCategories={favoriteCategories}
            onPlayStalkerChannel={(portal, item, playlist) => {
              setActivePortalId(null);
              setActiveSection(null);
              setActiveFavCategoryId(null);
              setPlayback({
                portal,
                item,
                playlist,
                origin: 'matches',
                originFocusKey: recallFocus('matches') || undefined,
              });
            }}
            onSwitchEngine={handleSwitchEngine}
            onNotify={showToast}
            onModalActiveChange={setMatchModalOpen}
          />
        ) : activeTab === 'settings' ? (
          <SettingsView
            settings={settings}
            favoriteCategories={favoriteCategories}
            onChange={handleSettingsChange}
            onModalActiveChange={setSettingsModalOpen}
          />
        ) : activeTab === 'favorites' && activeFavCategory && activeFavCatPortal ? (
          <FavoritesCategoryView
            favCategory={activeFavCategory}
            portal={activeFavCatPortal}
            searchQuery={searchQuery}
            favorites={favorites}
            onUpdatePortal={handleSavePortal}
            onPlayItem={(item, playlist) => {
              setActivePortalId(null);
              setActiveSection(null);
              setPlayback({
                portal: activeFavCatPortal,
                item,
                playlist,
                origin: 'favorites-cat',
                originFocusKey: `favcat-item:${item.id}:${item.seriesNumber || 0}`,
              });
            }}
            onToggleFavorite={handleToggleFavorite}
            onBackToFavorites={() => {
              const prevFavCat = `favcat:${activeFavCategory.id}`;
              setActiveFavCategoryId(null);
              waitAndFocus({ focusKey: prevFavCat, selector: 'main [data-focus-default="true"]' });
            }}
          />
        ) : activeTab === 'favorites' ? (
          <div className="zen-fade-in px-10 py-9">
            <div className="mb-8">
              <h1 className="font-display text-3xl font-bold tracking-tight text-[#F4F1EA]">
                Favorites
              </h1>
            </div>

            {filteredFavCats.length === 0 && filteredFavorites.length === 0 ? (
              <div className="flex h-64 flex-col items-center justify-center rounded-2xl border border-[#2B2823] bg-[#1C1A17] text-center">
                <Heart className="mb-3 h-8 w-8 text-[#8C6D33]" />
                <p className="text-base font-semibold text-[#F4F1EA]">No favorites</p>
              </div>
            ) : (
              <div className="space-y-9">
                {filteredFavCats.length > 0 && (
                  <section>
                    <h2 className="mb-3.5 text-sm font-semibold text-[#9E9B93]">Categories</h2>
                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                      {filteredFavCats.map((favCat, idx) => (
                        <FavCatCard
                          key={favCat.id}
                          favCat={favCat}
                          isDefault={idx === 0}
                          onOpen={() => {
                            const portal = portals.find((p) => p.id === favCat.portalId);
                            if (!portal) return;
                            rememberFocus('favorites', `favcat:${favCat.id}`);
                            setActivePortalId(null);
                            setActiveSection(null);
                            setActiveFavCategoryId(favCat.id);
                          }}
                          onRemove={() => {
                            const portal = portals.find((p) => p.id === favCat.portalId);
                            if (!portal) return;
                            handleToggleFavoriteCategory(portal, {
                              id: favCat.categoryId,
                              title: favCat.title,
                              mediaType: favCat.mediaType,
                            });
                          }}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {filteredFavorites.length > 0 && (
                  <section>
                    <h2 className="mb-3.5 text-sm font-semibold text-[#9E9B93]">
                      Channels, Movies &amp; Shows
                    </h2>
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                      {filteredFavorites.map((fav, idx) => {
                        const portal = portals.find((p) => p.id === fav.portalId);
                        if (!portal) return null;
                        return (
                          <FavItemCard
                            key={fav.id}
                            fav={fav}
                            imgUrl={getProxiedImageUrl(fav.item.logoUrl, portal)}
                            isDefault={filteredFavCats.length === 0 && idx === 0}
                            onOpen={() => {
                              rememberFocus('favorites', `favitem:${fav.id}`);
                              setActivePortalId(null);
                              setActiveSection(null);
                              setActiveFavCategoryId(null);
                              setPlayback({
                                portal,
                                item: fav.item,
                                playlist: filteredFavorites
                                  .filter((x) => x.mediaType === 'itv' && x.portalId === portal.id)
                                  .map((x) => x.item),
                                origin: 'favorites',
                                originFocusKey: `favitem:${fav.id}`,
                              });
                            }}
                            onRemove={() => handleToggleFavorite(portal, fav.item)}
                          />
                        );
                      })}
                    </div>
                  </section>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="zen-fade-in px-10 py-9">
            <div className="mb-8 flex items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-3xl font-bold tracking-tight text-[#F4F1EA]">
                  Home
                </h1>
              </div>
              <button
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={() => {
                  setEditingPortal(null);
                  setPortalModalOpen(true);
                }}
                className="flex shrink-0 items-center gap-2 rounded-xl border border-[#D4AF37] bg-[#D4AF37] px-5 py-3 text-sm font-bold text-[#121212] whitespace-nowrap"
              >
                <Plus className="h-4 w-4" strokeWidth={2.5} />
                Add Portal
              </button>
            </div>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {filteredPortals.map((portal, idx) => (
                <div
                  key={portal.id}
                  className="flex flex-col overflow-hidden rounded-[20px] border border-[#2C2C2C] bg-[#1E1E1E]"
                >
                  <button
                    type="button"
                    data-focusable="true"
                    data-focus-key={`portal:${portal.id}`}
                    data-focus-default={idx === 0 ? 'true' : undefined}
                    data-focus-scale="subtle"
                    onClick={() => {
                      rememberFocus('home', `portal:${portal.id}`);
                      setActiveFavCategoryId(null);
                      setActivePortalId(portal.id);
                      setActiveSection(null);
                    }}
                    className="flex flex-1 flex-col items-start p-6 text-left"
                  >
                    <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-xl border border-[#D4AF37]/30 bg-[#262215] text-[#D4AF37]">
                      <Server className="h-6 w-6" strokeWidth={1.8} />
                    </div>
                    <div className="w-full truncate font-display text-lg font-bold text-[#F4F1EA]">
                      {portal.name}
                    </div>
                    <div className="mt-1.5 flex items-center text-xs text-[#9E9B93]">
                      <span className="font-mono">{portal.macAddress}</span>
                    </div>
                  </button>
                  <div className="flex items-center justify-end gap-2 border-t border-[#2B2823] bg-[#161411] px-4 py-2.5">
                    <button
                      type="button"
                      data-focusable="true"
                      data-focus-scale="subtle"
                      onClick={() => {
                        setEditingPortal(portal);
                        setPortalModalOpen(true);
                      }}
                      aria-label={`Edit ${portal.name}`}
                      className="flex items-center gap-1.5 rounded-lg border border-transparent px-2.5 py-1.5 text-xs font-medium text-[#9E9B93] hover:border-[#2C2C2C] hover:text-[#F4F1EA]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      Edit
                    </button>
                    <button
                      type="button"
                      data-focusable="true"
                      data-focus-scale="subtle"
                      onClick={() => handleDeletePortal(portal.id)}
                      aria-label={`Delete ${portal.name}`}
                      className="flex items-center gap-1.5 rounded-lg border border-transparent px-2.5 py-1.5 text-xs font-medium text-[#9E9B93] hover:border-[#E05353]/40 hover:text-[#E05353]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Remove
                    </button>
                  </div>
                </div>
              ))}

              <button
                type="button"
                data-focusable="true"
                data-focus-default={filteredPortals.length === 0 ? 'true' : undefined}
                onClick={() => {
                  setEditingPortal(null);
                  setPortalModalOpen(true);
                }}
                className="flex min-h-[196px] flex-col items-center justify-center gap-3 rounded-[20px] border border-dashed border-[#3B362C] bg-[#171613] p-6 text-[#9E9B93] hover:border-[#D4AF37]/60 hover:text-[#F4F1EA]"
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#1E1E1E] text-[#D4AF37]">
                  <Plus className="h-6 w-6" />
                </div>
                <span className="text-sm font-semibold">Add Stalker Portal</span>
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Non-intrusive Obsidian Gold Toast */}
      {toast && (
        <div
          role="status"
          className="zen-fade-in pointer-events-none fixed bottom-8 left-1/2 z-40 -translate-x-1/2 rounded-xl border border-[#D4AF37]/50 bg-[#262215]/95 px-5 py-2.5 text-sm font-semibold text-[#F4F1EA] shadow-2xl"
        >
          {toast}
        </div>
      )}

      <AddPortalModal
        open={portalModalOpen}
        editingPortal={editingPortal}
        onClose={() => {
          setPortalModalOpen(false);
          setEditingPortal(null);
          waitAndFocus({ focusKey: recallFocus('home'), selector: 'main [data-focus-default="true"]' });
        }}
        onSave={handleSavePortal}
      />

      {playback && (
        <VideoPlayerModal
          portal={playback.portal}
          item={playback.item}
          playlist={playback.playlist}
          settings={settings}
          onUpdatePortal={handleSavePortal}
          onSwitchItem={(nextItem) =>
            setPlayback((prev) => (prev ? { ...prev, item: nextItem } : null))
          }
          onSwitchEngine={handleSwitchEngine}
          onClose={handleClosePlayer}
        />
      )}
    </div>
  );
}
