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
  Server,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AppSettings,
  MatchServer,
  PlayerEngine,
  SportMatch,
} from '../types';
import { destroyMatchSession } from '../lib/api';
import { focusFirstInScope, isBackEvent, WEBOS_KEYCODES } from '../lib/dpad';
import { isWebOsRuntime } from '../lib/storage';

interface MatchPlayerModalProps {
  match: SportMatch;
  sessionId?: string;
  servers: MatchServer[];
  initialServerIndex?: number;
  embedUrl?: string | null;
  embedReferer?: string | null;
  settings: AppSettings;
  onSwitchEngine: (engine: PlayerEngine) => void;
  onClose: () => void;
}

function isSafeHttpUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export const MatchPlayerModal: React.FC<MatchPlayerModalProps> = ({
  match,
  sessionId,
  servers,
  initialServerIndex = 0,
  embedUrl,
  settings,
  onSwitchEngine,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  const [serverIdx, setServerIdx] = useState(
    Math.max(0, Math.min(initialServerIndex, Math.max(0, servers.length - 1)))
  );
  const [mirrorIdx, setMirrorIdx] = useState(0);
  const [activeEngine, setActiveEngine] = useState<PlayerEngine>(settings.playerEngine);
  const [loading, setLoading] = useState(servers.length > 0);
  const [buffering, setBuffering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(false);
  const [serverMenuOpen, setServerMenuOpen] = useState(false);
  const [attemptSeq, setAttemptSeq] = useState(0);

  const activeServer = servers[serverIdx] || null;
  const safeEmbedUrl = isSafeHttpUrl(embedUrl) ? embedUrl : null;
  const useEmbedOnly = !activeServer && Boolean(safeEmbedUrl);

  const scheduleHideControls = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    setControlsVisible(true);
    hideTimerRef.current = window.setTimeout(() => {
      setControlsVisible(false);
      setServerMenuOpen(false);
    }, 2500);
  }, []);

  const destroyPlayback = useCallback(() => {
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
  }, []);

  useEffect(() => {
    return () => {
      destroyPlayback();
      void destroyMatchSession(sessionId);
    };
  }, [destroyPlayback, sessionId]);

  useEffect(() => {
    if (useEmbedOnly || !activeServer || !videoRef.current) return;
    const video = videoRef.current;
    let cancelled = false;

    destroyPlayback();
    setLoading(true);
    setBuffering(true);
    setError(null);

    const baseUrl = activeServer.playUrl || activeServer.streamUrl;
    const targetUrl =
      mirrorIdx > 0 && activeServer.playUrl
        ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}u=${mirrorIdx}`
        : baseUrl;

    const tryFallbackOrError = () => {
      if (cancelled) return;
      const totalMirrors = 1 + (activeServer.fallbackUrls?.length || 0);
      if (mirrorIdx + 1 < totalMirrors && activeServer.playUrl) {
        setMirrorIdx((m) => m + 1);
      } else {
        setLoading(false);
        setBuffering(false);
        setError('Stream unavailable.');
      }
    };

      const safePlay = (): Promise<void> => {
        try {
          return Promise.resolve(video.play());
        } catch (err) {
          return Promise.reject(err);
        }
      };

      const tryAutoplayVideo = () => {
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
                if (!cancelled && activeEngine === 'lg-hardware' && !video.canPlayType('application/vnd.apple.mpegurl')) {
                  setLoading(false);
                  setBuffering(false);
                  setError('Switch to Web Player.');
                } else {
                  tryFallbackOrError();
                }
              });
          });
      };

    if (activeEngine === 'lg-hardware') {
      const mediaOption = encodeURIComponent(
        JSON.stringify({
          option: {
            adaptiveStreaming: { audioOnly: false, seamlessPlay: true },
            transmission: { playTime: { start: 0 } },
          },
        })
      );
      const sourceEl = document.createElement('source');
      sourceEl.src = targetUrl;
      sourceEl.type = `application/vnd.apple.mpegurl;mediaOption=${mediaOption}`;
      video.appendChild(sourceEl);
      video.load();
      tryAutoplayVideo();
      return () => {
        cancelled = true;
      };
    }

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: !isWebOsRuntime(),
        lowLatencyMode: true,
        backBufferLength: 30,
        maxBufferLength: 18,
        manifestLoadingMaxRetry: 3,
        levelLoadingMaxRetry: 3,
        fragLoadingMaxRetry: 4,
        startLevel: -1,
      });
      hlsRef.current = hls;
      hls.loadSource(targetUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (cancelled) return;
        setLoading(false);
        tryAutoplayVideo();
      });
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (cancelled || !data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          tryFallbackOrError();
        }
      });
    } else {
      video.src = targetUrl;
      video.load();
      tryAutoplayVideo();
    }

    return () => {
      cancelled = true;
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [activeServer, mirrorIdx, activeEngine, useEmbedOnly, attemptSeq, destroyPlayback]);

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
        if (serverMenuOpen) {
          setServerMenuOpen(false);
          return;
        }
        onClose();
        return;
      }
      scheduleHideControls();
      if (e.keyCode === WEBOS_KEYCODES.PLAY || e.keyCode === WEBOS_KEYCODES.PAUSE || e.key === ' ') {
        if (!video) return;
        if (video.paused) void video.play().catch(() => {});
        else video.pause();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [scheduleHideControls, serverMenuOpen, onClose]);

  useEffect(() => {
    if (controlsVisible) {
      window.setTimeout(() => focusFirstInScope('[data-player-primary="true"]'), 40);
    }
  }, [controlsVisible]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => {});
    else video.pause();
    scheduleHideControls();
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
    scheduleHideControls();
  };

  const handleEngineSwap = () => {
    const next: PlayerEngine = activeEngine === 'web' ? 'lg-hardware' : 'web';
    setActiveEngine(next);
    onSwitchEngine(next);
    setError(null);
    scheduleHideControls();
  };

  const title =
    match.homeName && match.awayName ? `${match.homeName} vs ${match.awayName}` : 'Live Match';

  return (
    <div
      ref={containerRef}
      data-focus-scope="modal"
      className="fixed inset-0 z-50 h-screen w-screen overflow-hidden bg-black text-[#F4F1EA]"
      onMouseMove={scheduleHideControls}
      onClick={() => {
        const v = videoRef.current;
        if (v && v.muted) {
          v.muted = false;
          setIsMuted(false);
        }
        scheduleHideControls();
      }}
    >
      {useEmbedOnly && safeEmbedUrl ? (
        <>
          <iframe
            src={safeEmbedUrl}
            title={title}
            sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"
            allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            className="fixed inset-0 h-screen w-screen border-0 bg-black"
          />
          {!controlsVisible && (
            <button
              type="button"
              aria-label="Show player controls"
              onClick={(e) => {
                e.stopPropagation();
                scheduleHideControls();
              }}
              onTouchStart={(e) => {
                e.stopPropagation();
                scheduleHideControls();
              }}
              className="fixed inset-0 z-10 h-screen w-screen cursor-pointer bg-transparent focus:outline-none"
            />
          )}
        </>
      ) : (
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
          onError={() => {
            if (!loading) {
              setError('Stream unavailable.');
              setBuffering(false);
            }
          }}
        />
      )}

      {(loading || buffering) && !error && !useEmbedOnly && (
        <div className="pointer-events-none fixed inset-0 flex flex-col items-center justify-center gap-4 bg-black/30">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[#D4AF37]/30 bg-[#181612]/90">
            <Loader2 className="h-8 w-8 animate-spin text-[#D4AF37]" />
          </div>
          <p className="text-sm font-semibold text-[#F4F1EA]">
            {loading ? 'Loading…' : 'Buffering…'}
          </p>
        </div>
      )}

      {error && (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/80 p-8">
          <div className="w-full max-w-md rounded-2xl border border-[#2B2823] bg-[#191714] p-7 text-center shadow-2xl">
            <p className="font-display text-lg font-semibold text-[#F4F1EA]">{error}</p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={() => {
                  setMirrorIdx(0);
                  setAttemptSeq((n) => n + 1);
                }}
                className="flex items-center gap-2 rounded-xl border border-[#D4AF37] bg-[#D4AF37] px-5 py-2.5 text-sm font-bold text-[#121212]"
              >
                <RefreshCw className="h-4 w-4" />
                Retry
              </button>
              {servers.length > 1 && (
                <button
                  type="button"
                  data-focusable="true"
                  data-focus-scale="subtle"
                  onClick={() => {
                    setServerIdx((i) => (i + 1) % servers.length);
                    setMirrorIdx(0);
                    setError(null);
                  }}
                  className="flex items-center gap-2 rounded-xl border border-[#2C2C2C] bg-[#1E1E1E] px-5 py-2.5 text-sm font-medium text-[#F4F1EA]"
                >
                  <Server className="h-4 w-4 text-[#D4AF37]" />
                  Next Server
                </button>
              )}
              <button
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={handleEngineSwap}
                className="flex items-center gap-2 rounded-xl border border-[#2C2C2C] bg-[#1E1E1E] px-5 py-2.5 text-sm font-medium text-[#F4F1EA]"
              >
                {activeEngine === 'web' ? (
                  <Cpu className="h-4 w-4 text-[#D4AF37]" />
                ) : (
                  <Globe className="h-4 w-4 text-[#D4AF37]" />
                )}
                {activeEngine === 'web' ? 'LG Hardware' : 'Web Player'}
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

      {/* Top Scrim with Back button (always part of player controls) */}
      <div
        className={`fixed inset-x-0 top-0 z-20 flex items-center justify-between bg-gradient-to-b from-black/90 via-black/55 to-transparent px-6 pb-12 pt-6 transition-opacity duration-150 sm:px-10 sm:pt-8 ${
          controlsVisible ? 'pointer-events-none opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        <div
          className={`flex items-center gap-4 ${
            controlsVisible ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        >
          <button
            type="button"
            data-focusable="true"
            data-player-primary={useEmbedOnly ? 'true' : undefined}
            data-focus-scale="subtle"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            aria-label="Back"
            className="flex h-12 items-center gap-2 rounded-xl border border-[#2C2C2C] bg-[#191714]/90 px-4 text-sm font-semibold text-[#F4F1EA] shadow-lg backdrop-blur-sm hover:border-[#D4AF37]"
          >
            <ArrowLeft className="h-5 w-5" />
            <span>Back</span>
          </button>
          <div>
            <h1 className="font-arabic text-xl font-semibold text-[#F4F1EA]">{title}</h1>
            <div className="mt-1 flex items-center gap-2 text-xs text-[#9E9B93]">
              <span className="font-semibold text-[#FF6675]">LIVE</span>
              {activeServer && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{activeServer.name}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {!useEmbedOnly && (
          <div
            className={`flex items-center gap-3 ${
              controlsVisible ? 'pointer-events-auto' : 'pointer-events-none'
            }`}
          >
            {servers.length > 1 && (
              <div className="relative">
                <button
                  type="button"
                  data-focusable="true"
                  data-focus-scale="subtle"
                  onClick={() => {
                    setServerMenuOpen((o) => !o);
                    scheduleHideControls();
                  }}
                  className="flex items-center gap-2 rounded-xl border border-[#2C2C2C] bg-[#191714]/85 px-4 py-2.5 text-sm font-medium text-[#F4F1EA]"
                >
                  <Server className="h-4 w-4 text-[#D4AF37]" />
                  <span>{activeServer?.name || 'Servers'}</span>
                </button>
                {serverMenuOpen && (
                  <div className="absolute right-0 top-14 z-30 min-w-[180px] overflow-hidden rounded-xl border border-[#2B2823] bg-[#191714] p-1.5 shadow-2xl">
                    {servers.map((srv, idx) => (
                      <button
                        key={`${srv.name}-${idx}`}
                        type="button"
                        data-focusable="true"
                        data-focus-scale="subtle"
                        onClick={() => {
                          setServerIdx(idx);
                          setMirrorIdx(0);
                          setServerMenuOpen(false);
                          scheduleHideControls();
                        }}
                        className={`flex w-full items-center justify-between rounded-lg px-3.5 py-2.5 text-left text-sm font-medium ${
                          idx === serverIdx
                            ? 'bg-[#262215] text-[#D4AF37]'
                            : 'text-[#F4F1EA] hover:bg-[#23201B]'
                        }`}
                      >
                        <span className="truncate">{srv.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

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
              onClick={() => {
                setMirrorIdx(0);
                setAttemptSeq((n) => n + 1);
              }}
              aria-label="Reload"
              className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#191714]/85 text-[#F4F1EA]"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {/* Bottom Scrim */}
      {!useEmbedOnly && (
        <div
          className={`fixed inset-x-0 bottom-0 z-20 flex items-center justify-between gap-4 bg-gradient-to-t from-black/92 via-black/60 to-transparent px-6 pb-6 pt-14 transition-opacity duration-150 sm:px-10 sm:pb-8 ${
            controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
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
            onClick={toggleMute}
            aria-label={isMuted ? 'Unmute' : 'Mute'}
            className="flex h-12 w-12 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#191714]/85 text-[#F4F1EA]"
          >
            {isMuted ? (
              <VolumeX className="h-5 w-5 text-[#E05353]" />
            ) : (
              <Volume2 className="h-5 w-5" />
            )}
          </button>
        </div>
      )}
    </div>
  );
};
