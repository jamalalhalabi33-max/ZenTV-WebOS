import React, { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  ArrowLeft,
  Cpu,
  Globe,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AppSettings,
  PlayerEngine,
  ResolvedStreamInfo,
  StalkerMediaItem,
  StalkerPortal,
} from '../types';
import { destroyProxySession, resolveStream } from '../lib/api';
import { focusFirstInScope, isBackEvent, WEBOS_KEYCODES } from '../lib/dpad';
import { isWebOsRuntime } from '../lib/storage';

interface VideoPlayerModalProps {
  portal: StalkerPortal;
  item: StalkerMediaItem;
  playlist?: StalkerMediaItem[];
  settings: AppSettings;
  onUpdatePortal: (portal: StalkerPortal) => void;
  onSwitchItem: (item: StalkerMediaItem) => void;
  onSwitchEngine: (engine: PlayerEngine) => void;
  onClose: () => void;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const VideoPlayerModal: React.FC<VideoPlayerModalProps> = ({
  portal,
  item,
  playlist = [],
  settings,
  onUpdatePortal,
  onSwitchItem,
  onSwitchEngine,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const activeSessionRef = useRef<string | undefined>(undefined);
  const hasAttachedStreamRef = useRef(false);

  const [activeEngine, setActiveEngine] = useState<PlayerEngine>(settings.playerEngine);
  const [streamInfo, setStreamInfo] = useState<ResolvedStreamInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [buffering, setBuffering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [controlsVisible, setControlsVisible] = useState(false);
  const [attemptSeq, setAttemptSeq] = useState(0);

  const isLive = item.mediaType === 'itv';

  const currentIdx = playlist.findIndex((p) => p.id === item.id && p.cmd === item.cmd);
  const canSwitchPrev = isLive && currentIdx > 0;
  const canSwitchNext = isLive && currentIdx >= 0 && currentIdx < playlist.length - 1;

  const scheduleHideControls = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    setControlsVisible(true);
    hideTimerRef.current = window.setTimeout(() => {
      setControlsVisible(false);
    }, 2000);
  }, []);

  const cleanupPlayback = useCallback(async () => {
    hasAttachedStreamRef.current = false;
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    const video = videoRef.current;
    if (video) {
      video.pause();
      while (video.firstChild) video.removeChild(video.firstChild);
      video.removeAttribute('src');
      video.load();
    }
    if (activeSessionRef.current) {
      const sid = activeSessionRef.current;
      activeSessionRef.current = undefined;
      await destroyProxySession(sid);
    }
  }, []);

  // Sync engine toggle from Settings if updated
  useEffect(() => {
    setActiveEngine(settings.playerEngine);
  }, [settings.playerEngine]);

  // Resolve stream link through StalkerHek / HLS Mode backend
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setStreamInfo(null);

    const run = async () => {
      await cleanupPlayback();
      try {
        const resolved = await resolveStream(
          {
            portal,
            mediaType: item.mediaType,
            cmd: item.cmd,
            seriesNumber: item.seriesNumber,
            streamId: item.streamId,
          },
          settings
        );
        if (cancelled) {
          await destroyProxySession(resolved.sessionId);
          return;
        }
        activeSessionRef.current = resolved.sessionId;
        setStreamInfo(resolved);
        if (resolved.portalToken && resolved.portalToken !== portal.lastToken) {
          onUpdatePortal({ ...portal, lastToken: resolved.portalToken });
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to resolve stream link.');
          setLoading(false);
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
      void cleanupPlayback();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, item.cmd, item.seriesNumber, attemptSeq, settings.stalkerhekEnabled, settings.hlsModeEnabled]);

  // Attach resolved URL to Web Player (hls.js) OR LG Hardware Player (native webOS mediaOption)
  useEffect(() => {
    if (!streamInfo || !videoRef.current) return;
    const video = videoRef.current;
    let cancelled = false;

    const attach = () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      hasAttachedStreamRef.current = false;
      while (video.firstChild) video.removeChild(video.firstChild);
      video.removeAttribute('src');

      setError(null);
      setBuffering(true);
      hasAttachedStreamRef.current = true;

      const url = streamInfo.playUrl;
      const upstreamLower = (streamInfo.upstreamUrl || url).split('?')[0].toLowerCase();
      const isHls = streamInfo.streamKind === 'hls' || /\.m3u8?(\?|$)/i.test(url);

      const safePlay = (): Promise<void> => {
        try {
          return Promise.resolve(video.play());
        } catch (err) {
          return Promise.reject(err);
        }
      };

      const tryAutoplayVideo = (isLgHw: boolean) => {
        void safePlay()
          .then(() => {
            if (!cancelled) {
              setLoading(false);
              setBuffering(false);
              setIsPlaying(true);
            }
          })
          .catch(() => {
            if (cancelled) return;
            video.muted = true;
            setIsMuted(true);
            void safePlay()
              .then(() => {
                if (!cancelled) {
                  setLoading(false);
                  setBuffering(false);
                  setIsPlaying(true);
                }
              })
              .catch(() => {
                if (cancelled) return;
                setLoading(false);
                setBuffering(false);
                if (isLgHw && isHls && !video.canPlayType('application/vnd.apple.mpegurl')) {
                  setError('Switch to Web Player.');
                } else if (!isLgHw) {
                  setError('Enable HLS mode or switch to LG Hardware.');
                } else {
                  setError('Could not start stream on LG Hardware. Try Web Player.');
                }
              });
          });
      };

      if (activeEngine === 'lg-hardware') {
        // LG webOS Hardware Media Pipeline via native <video> + mediaOption JSON hint
        const mediaOption = encodeURIComponent(
          JSON.stringify(
            isHls
              ? {
                  mediaTransportType: 'HLS',
                  option: {
                    adaptiveStreaming: {
                      audioOnly: false,
                      seamlessPlay: true,
                    },
                    transmission: {
                      playTime: { start: 0 },
                    },
                  },
                }
              : streamInfo.streamKind === 'mpegts'
                ? {
                    mediaTransportType: 'PLEX',
                    option: {
                      transmission: {
                        playTime: { start: 0 },
                      },
                    },
                  }
                : {
                    option: {
                      transmission: {
                        playTime: { start: 0 },
                      },
                    },
                  }
          )
        );
        const fileMime = upstreamLower.endsWith('.mkv')
          ? 'video/x-matroska'
          : upstreamLower.endsWith('.webm')
            ? 'video/webm'
            : upstreamLower.endsWith('.avi')
              ? 'video/x-msvideo'
              : 'video/mp4';
        const mimeType = isHls
          ? `application/vnd.apple.mpegurl;mediaOption=${mediaOption}`
          : streamInfo.streamKind === 'mpegts'
            ? `video/mp2t;mediaOption=${mediaOption}`
            : fileMime;

        const sourceEl = document.createElement('source');
        sourceEl.src = url;
        sourceEl.type = mimeType;
        sourceEl.addEventListener('error', () => {
          if (!cancelled && hasAttachedStreamRef.current) {
            setLoading(false);
            setBuffering(false);
            setError('Could not load stream in LG Hardware player. Try Web Player.');
          }
        });
        video.appendChild(sourceEl);
        video.load();
        tryAutoplayVideo(true);
        return;
      }

      // Web Player mode (hls.js for HLS, direct HTML5 video for MP4/MKV/TS)
      if (isHls && Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: !isWebOsRuntime(),
          lowLatencyMode: isLive,
          backBufferLength: isLive ? 30 : 90,
          maxBufferLength: isLive ? 18 : 45,
          manifestLoadingMaxRetry: 4,
          levelLoadingMaxRetry: 4,
          fragLoadingMaxRetry: 6,
          startLevel: -1,
        });
        hlsRef.current = hls;
        hls.loadSource(url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (cancelled) return;
          setLoading(false);
          tryAutoplayVideo(false);
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (cancelled || !data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            hls.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else {
            setError('Playback interrupted. Retry or switch player engine.');
            setLoading(false);
            setBuffering(false);
          }
        });
      } else {
        video.src = url;
        video.load();
        tryAutoplayVideo(false);
      }
    };

    attach();
    return () => {
      cancelled = true;
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [streamInfo, activeEngine, isLive]);

  const durationRef = useRef(0);
  durationRef.current = duration;

  // Enter fullscreen strictly once on mount; exit strictly on unmount (only when user presses Back)
  useEffect(() => {
    const el = containerRef.current;
    let enteredFs = false;
    if (el && !document.fullscreenElement && typeof el.requestFullscreen === 'function') {
      void el.requestFullscreen().then(() => {
        enteredFs = true;
      }).catch(() => {});
    }
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      if (enteredFs && document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        void document.exitFullscreen().catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const video = videoRef.current;
      if (video && video.muted && !e.metaKey && !e.ctrlKey && !e.altKey) {
        video.muted = false;
        setIsMuted(false);
      }
      if (isBackEvent(e)) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      scheduleHideControls();
      if (e.keyCode === WEBOS_KEYCODES.PLAY || e.keyCode === WEBOS_KEYCODES.PAUSE || e.key === ' ') {
        if (!video) return;
        if (video.paused) {
          void video.play().catch(() => {});
        } else {
          video.pause();
        }
        return;
      }
      if (e.keyCode === WEBOS_KEYCODES.REWIND && !isLive && video) {
        video.currentTime = Math.max(0, video.currentTime - 10);
        return;
      }
      if (e.keyCode === WEBOS_KEYCODES.FAST_FORWARD && !isLive && video) {
        video.currentTime = Math.min(durationRef.current || 999999, video.currentTime + 10);
        return;
      }
      if ((e.keyCode === WEBOS_KEYCODES.CH_UP || e.key === 'PageUp') && canSwitchPrev) {
        onSwitchItem(playlist[currentIdx - 1]);
        return;
      }
      if ((e.keyCode === WEBOS_KEYCODES.CH_DOWN || e.key === 'PageDown') && canSwitchNext) {
        onSwitchItem(playlist[currentIdx + 1]);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [scheduleHideControls, onClose, isLive, canSwitchPrev, canSwitchNext, playlist, currentIdx, onSwitchItem]);

  useEffect(() => {
    if (controlsVisible) {
      window.setTimeout(() => focusFirstInScope('[data-player-primary="true"]'), 40);
    }
  }, [controlsVisible]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
    scheduleHideControls();
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
    scheduleHideControls();
  };

  const seekBy = (delta: number) => {
    const video = videoRef.current;
    if (!video || isLive) return;
    video.currentTime = Math.max(0, Math.min(duration || Infinity, video.currentTime + delta));
    scheduleHideControls();
  };

  const handleEngineSwap = () => {
    const next: PlayerEngine = activeEngine === 'web' ? 'lg-hardware' : 'web';
    setActiveEngine(next);
    onSwitchEngine(next);
    setError(null);
    scheduleHideControls();
  };

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div
      ref={containerRef}
      data-focus-scope="modal"
      className="fixed inset-0 z-50 h-screen w-screen overflow-hidden bg-black text-[#F4F1EA]"
      onMouseMove={isLive ? undefined : scheduleHideControls}
      onClick={() => {
        const v = videoRef.current;
        if (v && v.muted) {
          v.muted = false;
          setIsMuted(false);
        }
        scheduleHideControls();
      }}
    >
      <video
        ref={videoRef}
        playsInline
        autoPlay
        className="fixed inset-0 h-screen w-screen bg-black object-contain"
        onPlay={() => {
          setIsPlaying(true);
          setBuffering(false);
          setLoading(false);
        }}
        onPause={() => setIsPlaying(false)}
        onWaiting={() => setBuffering(true)}
        onPlaying={() => {
          setBuffering(false);
          setLoading(false);
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onDurationChange={(e) => setDuration(e.currentTarget.duration || 0)}
        onError={() => {
          if (hasAttachedStreamRef.current) {
            setLoading(false);
            setBuffering(false);
            setError('Could not play this stream with the active player engine.');
          }
        }}
      />

      {/* Loading / Buffering Overlay */}
      {(loading || buffering) && !error && (
        <div className="pointer-events-none fixed inset-0 flex flex-col items-center justify-center gap-4 bg-black/30">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[#D4AF37]/30 bg-[#181612]/90">
            <Loader2 className="h-8 w-8 animate-spin text-[#D4AF37]" />
          </div>
          <p className="text-sm font-semibold text-[#F4F1EA]">
            {loading ? 'Loading…' : 'Buffering…'}
          </p>
        </div>
      )}

      {/* Error Overlay */}
      {error && (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/80 p-8">
          <div className="w-full max-w-lg rounded-2xl border border-[#2B2823] bg-[#191714] p-7 text-center shadow-2xl">
            <p className="font-display text-lg font-semibold text-[#F4F1EA]">Couldn&apos;t play this stream</p>
            <p className="mt-2 text-sm leading-relaxed text-[#9E9B93]">{error}</p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={() => setAttemptSeq((n) => n + 1)}
                className="flex items-center gap-2 rounded-xl border border-[#D4AF37] bg-[#D4AF37] px-5 py-2.5 text-sm font-bold text-[#121212]"
              >
                <RefreshCw className="h-4 w-4" />
                Retry
              </button>
              <button
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={handleEngineSwap}
                className="flex items-center gap-2 rounded-xl border border-[#2C2C2C] bg-[#1E1E1E] px-5 py-2.5 text-sm font-medium text-[#F4F1EA]"
              >
                {activeEngine === 'web' ? <Cpu className="h-4 w-4 text-[#D4AF37]" /> : <Globe className="h-4 w-4 text-[#D4AF37]" />}
                Use {activeEngine === 'web' ? 'LG Hardware' : 'Web Player'}
              </button>
              <button
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={onClose}
                className="rounded-xl border border-[#2C2C2C] bg-[#1E1E1E] px-5 py-2.5 text-sm font-medium text-[#9E9B93]"
              >
                Back
              </button>
            </div>
          </div>
        </div>
      )}

      {isLive ? (
        /* Live TV: zero player controls — fullscreen playback + Back button only on press */
        <div
          className={`fixed left-8 top-8 z-20 transition-opacity duration-150 ${
            controlsVisible ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <button
            type="button"
            data-focusable="true"
            data-player-primary="true"
            data-focus-scale="subtle"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            aria-label="Back"
            className="flex h-12 items-center gap-2 rounded-xl border border-[#2C2C2C] bg-[#191714]/85 px-4 text-sm font-semibold text-[#F4F1EA] shadow-xl backdrop-blur-sm"
          >
            <ArrowLeft className="h-5 w-5" />
            <span>Back</span>
          </button>
        </div>
      ) : (
        <>
          {/* Movies & Shows: Top Scrim & Bar */}
          <div
            className={`fixed inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/90 via-black/55 to-transparent px-10 pb-12 pt-8 transition-opacity duration-150 ${
              controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
            }`}
          >
            <div className="flex items-center gap-4">
              <button
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={onClose}
                aria-label="Back"
                className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#191714]/85 text-[#F4F1EA]"
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
              <div>
                <h1 className="font-display text-xl font-semibold text-[#F4F1EA]">{item.name}</h1>
                <div className="mt-1 flex items-center gap-2 text-xs text-[#9E9B93]">
                  <span>{portal.name}</span>
                  <span aria-hidden="true">·</span>
                  <span>{item.mediaType === 'vod' ? 'Movie' : 'Show'}</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={handleEngineSwap}
                className="flex items-center gap-2 rounded-xl border border-[#2C2C2C] bg-[#191714]/85 px-4 py-2.5 text-sm font-medium text-[#F4F1EA]"
              >
                {activeEngine === 'lg-hardware' ? (
                  <Cpu className="h-4 w-4 text-[#D4AF37]" />
                ) : (
                  <Globe className="h-4 w-4 text-[#D4AF37]" />
                )}
                <span>{activeEngine === 'lg-hardware' ? 'LG Hardware' : 'Web Player'}</span>
              </button>
              <button
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={() => setAttemptSeq((n) => n + 1)}
                aria-label="Reload stream"
                className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#191714]/85 text-[#F4F1EA]"
              >
                <RefreshCw className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Movies & Shows: Bottom Scrim & Transport Controls */}
          <div
            className={`fixed inset-x-0 bottom-0 bg-gradient-to-t from-black/92 via-black/60 to-transparent px-10 pb-8 pt-14 transition-opacity duration-150 ${
              controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
            }`}
          >
            {duration > 0 && (
              <div className="mb-4 flex items-center gap-4">
                <span className="w-16 text-right font-mono text-xs tabular-nums text-[#F4F1EA]">
                  {formatTime(currentTime)}
                </span>
                <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-white/20">
                  <div
                    className="h-full bg-[#D4AF37] transition-all duration-150"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <span className="w-16 font-mono text-xs tabular-nums text-[#9E9B93]">
                  {formatTime(duration)}
                </span>
              </div>
            )}

            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  data-focusable="true"
                  data-player-primary="true"
                  data-focus-scale="subtle"
                  onClick={togglePlay}
                  className="flex h-12 items-center gap-2 rounded-xl border border-[#D4AF37] bg-[#D4AF37] px-6 text-sm font-bold text-[#121212]"
                >
                  {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  <span>{isPlaying ? 'Pause' : 'Play'}</span>
                </button>

                <button
                  type="button"
                  data-focusable="true"
                  data-focus-scale="subtle"
                  onClick={() => seekBy(-10)}
                  aria-label="Rewind 10 seconds"
                  className="flex h-12 items-center gap-1.5 rounded-xl border border-[#2C2C2C] bg-[#191714]/85 px-4 text-sm font-medium text-[#F4F1EA]"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span className="tabular-nums">10s</span>
                </button>
                <button
                  type="button"
                  data-focusable="true"
                  data-focus-scale="subtle"
                  onClick={() => seekBy(10)}
                  aria-label="Forward 10 seconds"
                  className="flex h-12 items-center gap-1.5 rounded-xl border border-[#2C2C2C] bg-[#191714]/85 px-4 text-sm font-medium text-[#F4F1EA]"
                >
                  <span className="tabular-nums">10s</span>
                  <RotateCw className="h-4 w-4" />
                </button>
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  data-focusable="true"
                  data-focus-scale="subtle"
                  onClick={toggleMute}
                  aria-label={isMuted ? 'Unmute' : 'Mute'}
                  className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#191714]/85 text-[#F4F1EA]"
                >
                  {isMuted ? <VolumeX className="h-5 w-5 text-[#E05353]" /> : <Volume2 className="h-5 w-5" />}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
