import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, RefreshCw, Server, X } from 'lucide-react';
import type {
  AppSettings,
  FavoriteCategory,
  MatchServer,
  PlayerEngine,
  SportMatch,
  StalkerMediaItem,
  StalkerPortal,
} from '../types';
import {
  destroyMatchSession,
  fetchBeinSchedule,
  fetchMatches,
  getMatchLogoUrl,
  resolveMatchStreams,
} from '../lib/api';
import { findBeinChannelInSchedule } from '../lib/beinMatcher';
import { resolveBeinChannelTarget } from '../lib/beinResolver';
import { isBackEvent, recallFocus, rememberFocus, waitAndFocus } from '../lib/dpad';
import { filterAndRank } from '../lib/searchMatcher';
import { MatchesIcon } from './MatchesIcon';
import { MatchPlayerModal } from './MatchPlayerModal';

const AUTO_REFRESH_MS = 60_000; // Every 1 minute
const EARLY_LIVE_WINDOW_MS = 90_000;
const LIVE_WINDOW_MS = 130 * 60_000;

function isMatchLiveNow(match: SportMatch, nowMs: number): boolean {
  if (match.status === 'finished') return false;
  if (match.status === 'live') return true;
  if (match.startEpochMs > 0) {
    const start = match.startEpochMs - EARLY_LIVE_WINDOW_MS;
    const end = match.startEpochMs + LIVE_WINDOW_MS;
    return nowMs >= start && nowMs <= end;
  }
  return false;
}

function preserveKnownKickoffTimes(
  freshMatches: SportMatch[],
  prevMatches: SportMatch[]
): SportMatch[] {
  if (!prevMatches.length) return freshMatches;
  const byId = new Map(prevMatches.map((m) => [m.id, m]));
  return freshMatches.map((m) => {
    if (m.startEpochMs > 0) return m;
    const prev = byId.get(m.id);
    if (!prev || prev.startEpochMs <= 0) return m;
    return {
      ...m,
      startEpochMs: prev.startEpochMs,
      localTimeText: m.localTimeText === 'TBD' ? prev.localTimeText : m.localTimeText,
    };
  });
}

interface TeamLogoSlotProps {
  logoUrl: string;
  teamName: string;
  ended: boolean;
}

const TeamLogoSlot: React.FC<TeamLogoSlotProps> = ({ logoUrl, teamName, ended }) => {
  const [failed, setFailed] = useState(false);
  const proxied = getMatchLogoUrl(logoUrl);

  useEffect(() => {
    setFailed(false);
  }, [logoUrl]);

  return (
    <div className="flex flex-1 items-center justify-center">
      {proxied && !failed ? (
        <img
          src={proxied}
          alt={teamName}
          onError={() => setFailed(true)}
          draggable={false}
          className={`h-16 w-16 select-none object-contain p-1 sm:h-24 sm:w-24 ${
            ended ? 'opacity-45 grayscale-[55%] brightness-75' : 'opacity-100'
          }`}
        />
      ) : (
        <div
          className={`flex h-16 w-16 flex-col items-center justify-center gap-1.5 text-center sm:h-24 sm:w-24 ${
            ended ? 'opacity-45' : 'opacity-90'
          }`}
        >
          <MatchesIcon className="h-10 w-10 text-[#D4AF37]/75" />
          {teamName && (
            <span className="font-arabic line-clamp-1 max-w-full text-[11px] font-semibold text-[#F4F1EA]">
              {teamName}
            </span>
          )}
        </div>
      )}
    </div>
  );
};

interface MatchesViewProps {
  searchQuery: string;
  settings: AppSettings;
  portals: StalkerPortal[];
  favoriteCategories: FavoriteCategory[];
  onPlayStalkerChannel: (
    portal: StalkerPortal,
    item: StalkerMediaItem,
    playlist: StalkerMediaItem[]
  ) => void;
  onSwitchEngine: (engine: PlayerEngine) => void;
  onNotify: (msg: string) => void;
  onModalActiveChange?: (active: boolean) => void;
}

export const MatchesView: React.FC<MatchesViewProps> = ({
  searchQuery,
  settings,
  portals,
  favoriteCategories,
  onPlayStalkerChannel,
  onSwitchEngine,
  onNotify,
  onModalActiveChange,
}) => {
  const [matches, setMatches] = useState<SportMatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const [sourcePicker, setSourcePicker] = useState<{
    match: SportMatch;
    sessionId?: string;
    servers: MatchServer[];
    embedUrl?: string | null;
    embedReferer?: string | null;
  } | null>(null);

  const [activePlayback, setActivePlayback] = useState<{
    match: SportMatch;
    sessionId?: string;
    servers: MatchServer[];
    initialServerIndex: number;
    embedUrl?: string | null;
    embedReferer?: string | null;
  } | null>(null);

  const mountedRef = useRef(true);
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    onModalActiveChange?.(Boolean(sourcePicker || activePlayback));
  }, [sourcePicker, activePlayback, onModalActiveChange]);

  const loadMatches = useCallback(async (isSilent: boolean) => {
    if (!isSilent && !hasLoadedRef.current) setLoading(true);
    if (isSilent) setRefreshing(true);
    try {
      const data = await fetchMatches(settings.matchSourceMode || 'default');
      if (!mountedRef.current) return;
      setMatches((prev) => preserveKnownKickoffTimes(data.matches || [], prev));
      setNowMs(Date.now());
      setError(null);
      hasLoadedRef.current = true;
    } catch (err) {
      if (!mountedRef.current) return;
      if (!hasLoadedRef.current) {
        setError(err instanceof Error ? err.message : 'Unable to load matches.');
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [settings.matchSourceMode]);

  // Fetch immediately on mount and poll every 60 seconds
  useEffect(() => {
    mountedRef.current = true;
    void loadMatches(false);

    const pollId = window.setInterval(() => {
      void loadMatches(true);
    }, AUTO_REFRESH_MS);

    return () => {
      mountedRef.current = false;
      window.clearInterval(pollId);
    };
  }, [loadMatches]);

  // Initial D-pad focus onto first card once loaded
  useEffect(() => {
    if (!loading && matches.length > 0 && !activePlayback && !sourcePicker) {
      waitAndFocus({
        focusKey: recallFocus('matches'),
        selector: 'main [data-focus-default="true"]',
        timeoutMs: 600,
      });
    }
  }, [loading, matches.length, activePlayback, sourcePicker]);

  // Back button closes server picker cleanly
  useEffect(() => {
    if (!sourcePicker) return;
    waitAndFocus({ selector: '[data-focus-picker-default="true"]', timeoutMs: 400 });
    const onKeyDown = (e: KeyboardEvent) => {
      if (isBackEvent(e)) {
        e.preventDefault();
        e.stopPropagation();
        const sid = sourcePicker.sessionId;
        const mId = sourcePicker.match.id;
        setSourcePicker(null);
        void destroyMatchSession(sid);
        waitAndFocus({ focusKey: `match:${mId}`, selector: 'main [data-focus-default="true"]' });
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [sourcePicker]);

  const launchDefaultMatch = useCallback(
    async (match: SportMatch) => {
      try {
        const res = await resolveMatchStreams({
          watchUrl: match.watchUrl,
          externalMatchId: match.externalMatchId,
          matchCardId: match.id,
        });
        if (!mountedRef.current) {
          void destroyMatchSession(res.sessionId);
          return;
        }
        if (res.servers.length === 1) {
          setActivePlayback({
            match,
            sessionId: res.sessionId,
            servers: res.servers,
            initialServerIndex: 0,
            embedUrl: res.embedUrl,
            embedReferer: res.embedReferer,
          });
        } else if (res.servers.length > 1) {
          setSourcePicker({
            match,
            sessionId: res.sessionId,
            servers: res.servers,
            embedUrl: res.embedUrl,
            embedReferer: res.embedReferer,
          });
        } else if (res.embedUrl) {
          setActivePlayback({
            match,
            servers: [],
            initialServerIndex: 0,
            embedUrl: res.embedUrl,
            embedReferer: res.embedReferer,
          });
        } else {
          onNotify(res.errorMessage || 'No stream available');
        }
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Connection failed');
      }
    },
    [onNotify]
  );

  const handleOpenMatch = useCallback(
    async (match: SportMatch) => {
      if (resolvingId) return;
      rememberFocus('matches', `match:${match.id}`);
      setResolvingId(match.id);
      try {
        if (settings.matchSourceMode === 'bein_ar' && settings.beinFavoriteCategoryId) {
          try {
            let chNum: number | null =
              match.beinChannelNumber && match.beinChannelNumber >= 1 && match.beinChannelNumber <= 9
                ? match.beinChannelNumber
                : null;
            if (!chNum) {
              const scheduleData = await fetchBeinSchedule(false);
              chNum = findBeinChannelInSchedule(match, scheduleData.entries || []);
            }
            if (chNum && chNum >= 1 && chNum <= 9) {
              const target = await resolveBeinChannelTarget({
                selectedCategoryId: settings.beinFavoriteCategoryId,
                channelNumber: chNum,
                favoriteCategories,
                portals,
              });
              if (target && mountedRef.current) {
                onPlayStalkerChannel(target.portal, target.item, target.playlist);
                return;
              }
            }
          } catch {
            // Fall back seamlessly to default match source
          }
        }
        await launchDefaultMatch(match);
      } finally {
        if (mountedRef.current) setResolvingId(null);
      }
    },
    [
      resolvingId,
      settings.matchSourceMode,
      settings.beinFavoriteCategoryId,
      favoriteCategories,
      portals,
      onPlayStalkerChannel,
      launchDefaultMatch,
    ]
  );

  const filteredMatches = useMemo(
    () =>
      filterAndRank(
        matches,
        searchQuery,
        (m) => `${m.homeName} ${m.awayName} ${m.leagueName || ''} ${m.channelLabel || ''}`
      ),
    [matches, searchQuery]
  );

  const closePlayer = useCallback(() => {
    const returnId = activePlayback?.match.id;
    setActivePlayback(null);
    waitAndFocus({
      focusKey: returnId ? `match:${returnId}` : recallFocus('matches'),
      selector: 'main [data-focus-default="true"]',
    });
  }, [activePlayback]);

  return (
    <div className="zen-fade-in px-10 py-9">
      <div className="mb-8 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <MatchesIcon className="h-7 w-7 text-[#D4AF37]" />
          <h1 className="font-display text-3xl font-bold tracking-tight text-[#F4F1EA]">Matches</h1>
        </div>
        <button
          type="button"
          data-focusable="true"
          data-focus-scale="subtle"
          onClick={() => void loadMatches(true)}
          aria-label="Refresh matches"
          className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#1C1A17] text-[#D4AF37]"
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {loading ? (
        <div className="flex h-72 flex-col items-center justify-center gap-3">
          <Loader2 className="h-8 w-8 animate-spin text-[#D4AF37]" />
          <span className="text-sm font-medium text-[#9E9B93]">Loading…</span>
        </div>
      ) : error ? (
        <div className="flex h-64 flex-col items-center justify-center gap-4 rounded-2xl border border-[#2B2823] bg-[#1C1A17] p-6 text-center">
          <p className="text-base font-semibold text-[#F4F1EA]">{error}</p>
          <button
            type="button"
            data-focusable="true"
            data-focus-default="true"
            data-focus-scale="subtle"
            onClick={() => void loadMatches(false)}
            className="flex items-center gap-2 rounded-xl border border-[#D4AF37] bg-[#D4AF37] px-5 py-2.5 text-sm font-bold text-[#121212]"
          >
            <RefreshCw className="h-4 w-4" />
            Retry
          </button>
        </div>
      ) : filteredMatches.length === 0 ? (
        <div className="flex h-64 flex-col items-center justify-center rounded-2xl border border-[#2B2823] bg-[#1C1A17] text-center">
          <MatchesIcon className="mb-3 h-9 w-9 text-[#8C6D33]" />
          <p className="text-base font-semibold text-[#F4F1EA]">No matches</p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:gap-4">
          {filteredMatches.map((match, idx) => {
            const live = isMatchLiveNow(match, nowMs);
            const ended = match.status === 'finished';
            const hasScore = match.homeScore != null && match.awayScore != null;
            const finalScore = hasScore ? `${match.homeScore} - ${match.awayScore}` : '';
            const isResolving = resolvingId === match.id;

            const cardClass = live
              ? 'border-2 border-[#E54856]/70 bg-gradient-to-b from-[#541923] to-[#300E14] hover:from-[#661E2B] hover:border-[#FF6675]'
              : ended
                ? 'border border-[#2C2C32] bg-gradient-to-b from-[#1A1A1E] to-[#121215]'
                : 'border-[1.5px] border-[#D4AF37]/55 bg-gradient-to-b from-[#423514] to-[#28200C]';

            return (
              <button
                key={match.id}
                type="button"
                data-focusable="true"
                data-focus-key={`match:${match.id}`}
                data-focus-default={idx === 0 ? 'true' : undefined}
                data-focus-scale="subtle"
                data-card-variant={live ? 'live' : ended ? 'ended' : 'gold'}
                aria-label={`${match.homeName} vs ${match.awayName}`}
                onClick={() => {
                  if (live) {
                    void handleOpenMatch(match);
                  } else if (ended) {
                    onNotify('FT');
                  } else {
                    onNotify(match.localTimeText || 'TBD');
                  }
                }}
                className={`relative flex min-h-[120px] w-full items-center justify-between gap-1.5 rounded-[14px] px-2.5 py-3 text-center transition-colors sm:min-h-[144px] sm:gap-2 sm:px-4 ${cardClass}`}
              >
                <TeamLogoSlot logoUrl={match.homeLogo} teamName={match.homeName} ended={ended} />

                <div className="flex w-14 shrink-0 flex-col items-center justify-center sm:w-20">
                  {isResolving ? (
                    <Loader2 className="h-6 w-6 animate-spin text-[#D4AF37]" />
                  ) : live ? (
                    <span className="font-display text-xl font-bold tracking-wide text-[#F4F1EA]">
                      VS
                    </span>
                  ) : ended ? (
                    <>
                      <span className="font-display text-lg font-bold tabular-nums text-[#9E9B93]">
                        {hasScore ? finalScore : 'FT'}
                      </span>
                      {hasScore && (
                        <span className="mt-0.5 text-xs font-semibold text-[#9E9B93]/70">FT</span>
                      )}
                    </>
                  ) : (
                    <>
                      <span className="font-display text-sm font-bold tracking-wide text-[#D4AF37]">
                        VS
                      </span>
                      <span className="font-display mt-0.5 text-base font-bold tabular-nums text-[#F4F1EA]">
                        {match.localTimeText || 'TBD'}
                      </span>
                    </>
                  )}
                  {settings.matchSourceMode === 'bein_ar' &&
                    match.beinChannelNumber &&
                    match.beinChannelNumber >= 1 &&
                    match.beinChannelNumber <= 9 && (
                      <span className="mt-1 text-[10px] font-bold tracking-wide text-[#D4AF37]">
                        beIN {match.beinChannelNumber}
                      </span>
                    )}
                </div>

                <TeamLogoSlot logoUrl={match.awayLogo} teamName={match.awayName} ended={ended} />
              </button>
            );
          })}
        </div>
      )}

      {/* ZenTV Server Picker Modal (MatchesSourceDialog equivalent) */}
      {sourcePicker && (
        <div
          data-focus-scope="modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-6 backdrop-blur-sm"
        >
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[#2B2823] bg-[#1C1A17] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#2B2823] px-6 py-4">
              <div className="min-w-0">
                <h2 className="font-arabic truncate text-lg font-bold text-[#F4F1EA]">
                  {sourcePicker.match.homeName && sourcePicker.match.awayName
                    ? `${sourcePicker.match.homeName} vs ${sourcePicker.match.awayName}`
                    : 'Servers'}
                </h2>
              </div>
              <button
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={() => {
                  const sid = sourcePicker.sessionId;
                  const mId = sourcePicker.match.id;
                  setSourcePicker(null);
                  void destroyMatchSession(sid);
                  waitAndFocus({ focusKey: `match:${mId}`, selector: 'main [data-focus-default="true"]' });
                }}
                aria-label="Close"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#2C2C2C] bg-[#141311] text-[#9E9B93]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-80 space-y-2 overflow-y-auto p-4">
              {sourcePicker.servers.map((srv, idx) => (
                <button
                  key={`${srv.name}-${idx}`}
                  type="button"
                  data-focusable="true"
                  data-focus-picker-default={idx === 0 ? 'true' : undefined}
                  data-focus-scale="subtle"
                  onClick={() => {
                    const chosen = sourcePicker;
                    setSourcePicker(null);
                    setActivePlayback({
                      match: chosen.match,
                      sessionId: chosen.sessionId,
                      servers: chosen.servers,
                      initialServerIndex: idx,
                      embedUrl: chosen.embedUrl,
                      embedReferer: chosen.embedReferer,
                    });
                  }}
                  className="flex w-full items-center gap-3 rounded-xl border border-[#2C2C2C] bg-[#141311] px-4 py-3.5 text-left text-sm font-semibold text-[#F4F1EA] hover:border-[#D4AF37]"
                >
                  <Server className="h-4 w-4 shrink-0 text-[#D4AF37]" />
                  <span className="truncate">{srv.name}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {activePlayback && (
        <MatchPlayerModal
          match={activePlayback.match}
          sessionId={activePlayback.sessionId}
          servers={activePlayback.servers}
          initialServerIndex={activePlayback.initialServerIndex}
          embedUrl={activePlayback.embedUrl}
          embedReferer={activePlayback.embedReferer}
          settings={settings}
          onSwitchEngine={onSwitchEngine}
          onClose={closePlayer}
        />
      )}
    </div>
  );
};
