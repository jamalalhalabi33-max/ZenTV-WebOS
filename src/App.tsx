import React, { useCallback, useEffect, useState } from 'react';
import {
  Heart,
  Home,
  Pencil,
  Plus,
  Search,
  Server,
  Settings,
  Trash2,
} from 'lucide-react';
import type {
  AppSettings,
  PlayerEngine,
  StalkerFavorite,
  StalkerMediaItem,
  StalkerMediaType,
  StalkerPortal,
} from './types';
import { ensureWebOsProxyService, getProxiedImageUrl } from './lib/api';
import {
  focusFirstInScope,
  getDirectionFromEvent,
  isBackEvent,
  moveSpatialFocus,
  setSpatialFocus,
} from './lib/dpad';
import {
  loadFavorites,
  loadPortals,
  loadSettings,
  saveFavorites,
  savePortals,
  saveSettings,
} from './lib/storage';
import { AddPortalModal } from './components/AddPortalModal';
import { MediaImage } from './components/MediaImage';
import { PortalBrowserView } from './components/PortalBrowserView';
import { SettingsView } from './components/SettingsView';
import { VideoPlayerModal } from './components/VideoPlayerModal';

type NavTab = 'home' | 'favorites' | 'settings';

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [portals, setPortals] = useState<StalkerPortal[]>(() => loadPortals());
  const [favorites, setFavorites] = useState<StalkerFavorite[]>(() => loadFavorites());

  const [activeTab, setActiveTab] = useState<NavTab>(() => loadSettings().startScreen);
  const [searchQuery, setSearchQuery] = useState('');

  // Portal browsing state
  const [activePortalId, setActivePortalId] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<StalkerMediaType | null>(null);

  // Add/Edit modal state
  const [portalModalOpen, setPortalModalOpen] = useState(false);
  const [editingPortal, setEditingPortal] = useState<StalkerPortal | null>(null);

  // Active playback state
  const [playback, setPlayback] = useState<{
    portal: StalkerPortal;
    item: StalkerMediaItem;
    playlist: StalkerMediaItem[];
  } | null>(null);

  const activePortal = portals.find((p) => p.id === activePortalId) || null;

  // Boot webOS bundled StalkerHek proxy service if running on LG TV
  useEffect(() => {
    void ensureWebOsProxyService();
    window.setTimeout(() => focusFirstInScope(), 80);
  }, []);

  // Persist changes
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
      if (activePortalId === portalId) {
        setActivePortalId(null);
        setActiveSection(null);
      }
    },
    [activePortalId]
  );

  const handleToggleFavorite = useCallback((portal: StalkerPortal, item: StalkerMediaItem) => {
    setFavorites((prev) => {
      const exists = prev.some(
        (f) => f.portalId === portal.id && f.item.id === item.id && f.item.mediaType === item.mediaType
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
      return next;
    });
  }, []);

  const handleSwitchEngine = useCallback(
    (engine: PlayerEngine) => {
      handleSettingsChange({ ...settings, playerEngine: engine });
    },
    [settings, handleSettingsChange]
  );

  // Global LG webOS TV D-pad & Back button controller
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (playback) return; // Player modal manages its own remote keys

      const target = e.target as HTMLElement | null;
      const isTextInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');

      if (isBackEvent(e)) {
        e.preventDefault();
        if (portalModalOpen) {
          setPortalModalOpen(false);
          setEditingPortal(null);
          return;
        }
        if (activeSection) {
          setActiveSection(null);
          return;
        }
        if (activePortalId) {
          setActivePortalId(null);
          return;
        }
        if (activeTab !== 'home') {
          setActiveTab('home');
        }
        return;
      }

      const dir = getDirectionFromEvent(e);
      if (dir) {
        // Allow cursor left/right inside focused text inputs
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
  }, [playback, portalModalOpen, activeSection, activePortalId, activeTab]);

  const filteredPortals = portals.filter((p) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.portalUrl.toLowerCase().includes(q) ||
      p.macAddress.toLowerCase().includes(q)
    );
  });

  const filteredFavorites = favorites.filter((f) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      f.item.name.toLowerCase().includes(q) || f.portalName.toLowerCase().includes(q)
    );
  });

  const navItems: Array<{ id: NavTab; label: string; icon: typeof Home }> = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'favorites', label: 'Favorites', icon: Heart },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#121212] text-[#F4F1EA]">
      {/* Authentic ZenTV Obsidian Gold Left Navigation Rail */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-[#2B2823] bg-[#1C1A17] px-5 py-7">
        {/* ZenTV Logo */}
        <div className="mb-7 flex items-center px-2">
          <img
            src="./brand/zentv-logo.png"
            alt="ZenTV"
            className="h-11 w-auto select-none object-contain"
            draggable={false}
          />
        </div>

        {/* Search Rail Input */}
        <div className="relative mb-6">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#D4AF37]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search…"
            data-focusable="true"
            className="w-full rounded-xl border border-[#2B2823] bg-[#131210] py-2.5 pl-10 pr-3 text-sm text-[#F4F1EA] placeholder-[#7A7872]"
          />
        </div>

        {/* Primary TV Nav Links */}
        <nav className="flex flex-1 flex-col gap-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id && !activePortal;
            return (
              <button
                key={item.id}
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={() => {
                  setActiveTab(item.id);
                  setActivePortalId(null);
                  setActiveSection(null);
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

        {/* Quiet Active Engine Summary at Bottom of Rail */}
        <div className="mt-auto border-t border-[#2B2823] pt-4 text-xs leading-relaxed text-[#7A7872]">
          <div className="text-[#9E9B93]">
            {settings.playerEngine === 'lg-hardware' ? 'LG Hardware Player' : 'Web Player'}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5">
            <span>{settings.stalkerhekEnabled ? 'Stalkerhek On' : 'Stalkerhek Off'}</span>
            <span aria-hidden="true">·</span>
            <span>{settings.hlsModeEnabled ? 'HLS On' : 'HLS Off'}</span>
          </div>
        </div>
      </aside>

      {/* Main Content Canvas */}
      <main className="zen-scroll relative flex-1 overflow-x-hidden bg-[#121212]">
        {activePortal ? (
          <PortalBrowserView
            portal={activePortal}
            section={activeSection}
            searchQuery={searchQuery}
            settings={settings}
            favorites={favorites}
            onSelectSection={setActiveSection}
            onUpdatePortal={handleSavePortal}
            onPlayItem={(item, playlist) => setPlayback({ portal: activePortal, item, playlist })}
            onToggleFavorite={handleToggleFavorite}
            onBackToHome={() => {
              setActivePortalId(null);
              setActiveSection(null);
            }}
          />
        ) : activeTab === 'settings' ? (
          <SettingsView settings={settings} onChange={handleSettingsChange} />
        ) : activeTab === 'favorites' ? (
          <div className="zen-fade-in px-10 py-9">
            <div className="mb-8">
              <h1 className="font-display text-3xl font-bold tracking-tight text-[#F4F1EA]">
                Favorites
              </h1>
              <p className="mt-1.5 text-sm text-[#9E9B93]">
                Quick access to saved Live TV channels, movies, and shows.
              </p>
            </div>

            {filteredFavorites.length === 0 ? (
              <div className="flex h-64 flex-col items-center justify-center rounded-2xl border border-[#2B2823] bg-[#1C1A17] text-center">
                <Heart className="mb-3 h-8 w-8 text-[#8C6D33]" />
                <p className="text-base font-semibold text-[#F4F1EA]">No favorites yet</p>
                <p className="mt-1 text-sm text-[#9E9B93]">
                  Select the star icon on any channel, movie, or show to save it here.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {filteredFavorites.map((fav) => {
                  const portal = portals.find((p) => p.id === fav.portalId);
                  if (!portal) return null;
                  const imgUrl = getProxiedImageUrl(fav.item.logoUrl, portal, settings);
                  return (
                    <button
                      key={fav.id}
                      type="button"
                      data-focusable="true"
                      data-focus-scale="subtle"
                      onClick={() =>
                        setPlayback({
                          portal,
                          item: fav.item,
                          playlist: filteredFavorites
                            .filter((x) => x.mediaType === 'itv' && x.portalId === portal.id)
                            .map((x) => x.item),
                        })
                      }
                      className="flex flex-col overflow-hidden rounded-2xl border border-[#2B2823] bg-[#1E1E1E] p-4 text-left"
                    >
                      <div className="mb-3 flex h-24 w-full items-center justify-center overflow-hidden rounded-xl bg-[#141311] p-2">
                        <MediaImage
                          src={imgUrl}
                          alt={fav.item.name}
                          mediaType={fav.mediaType}
                          fit={fav.mediaType === 'itv' ? 'contain' : 'cover'}
                        />
                      </div>
                      <div className="font-arabic truncate text-sm font-semibold text-[#F4F1EA]">
                        {fav.item.name}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-xs text-[#9E9B93]">
                        <span className="truncate">{fav.portalName}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {fav.mediaType === 'itv'
                            ? 'Live'
                            : fav.mediaType === 'vod'
                              ? 'Movie'
                              : 'Show'}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          /* Home / Stalker Portals Screen */
          <div className="zen-fade-in px-10 py-9">
            <div className="mb-8 flex items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-3xl font-bold tracking-tight text-[#F4F1EA]">
                  Home
                </h1>
                <p className="mt-1.5 text-sm text-[#9E9B93]">
                  Select a Stalker portal to browse Live TV, Movies, and Shows.
                </p>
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
              {filteredPortals.map((portal) => (
                <div
                  key={portal.id}
                  className="flex flex-col overflow-hidden rounded-2xl border border-[#2B2823] bg-[#1C1A17]"
                >
                  <button
                    type="button"
                    data-focusable="true"
                    data-focus-scale="subtle"
                    onClick={() => {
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
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-[#9E9B93]">
                      <span className="font-mono">{portal.macAddress}</span>
                      <span aria-hidden="true">·</span>
                      <span>{portal.stbModel}</span>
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

              {/* ZenTV Signature Add Square Card */}
              <button
                type="button"
                data-focusable="true"
                onClick={() => {
                  setEditingPortal(null);
                  setPortalModalOpen(true);
                }}
                className="flex min-h-[196px] flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[#3B362C] bg-[#171613] p-6 text-[#9E9B93] hover:border-[#D4AF37]/60 hover:text-[#F4F1EA]"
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

      {/* Add / Edit Stalker Portal Modal */}
      <AddPortalModal
        open={portalModalOpen}
        editingPortal={editingPortal}
        settings={settings}
        onClose={() => {
          setPortalModalOpen(false);
          setEditingPortal(null);
        }}
        onSave={handleSavePortal}
      />

      {/* Full-Screen Dual-Engine Video Player */}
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
          onClose={() => setPlayback(null)}
        />
      )}
    </div>
  );
}
