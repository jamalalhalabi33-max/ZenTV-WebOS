import React, { useState } from 'react';
import {
  Cpu,
  Globe,
  Home,
  Layers,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
  Tv,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import type { AppSettings, StartScreen, StbModel } from '../types';
import { STB_PROFILES } from '../types';
import { checkProxyHealth } from '../lib/api';
import { isWebOsRuntime } from '../lib/storage';
import { ZenSwitch } from './ZenSwitch';

interface SettingsViewProps {
  settings: AppSettings;
  onChange: (next: AppSettings) => void;
}

const START_SCREENS: Array<{ value: StartScreen; label: string }> = [
  { value: 'home', label: 'Home' },
  { value: 'favorites', label: 'Favorites' },
  { value: 'settings', label: 'Settings' },
];

export const SettingsView: React.FC<SettingsViewProps> = ({ settings, onChange }) => {
  const [proxyDraft, setProxyDraft] = useState(settings.proxyBaseUrl);
  const [proxyStatus, setProxyStatus] = useState<'idle' | 'checking' | 'ok' | 'err'>('idle');
  const onWebOs = isWebOsRuntime();

  const update = (patch: Partial<AppSettings>) => {
    onChange({ ...settings, ...patch });
  };

  const cycleStbModel = () => {
    const idx = STB_PROFILES.findIndex((p) => p.model === settings.defaultStbModel);
    const next = STB_PROFILES[(idx + 1) % STB_PROFILES.length].model as StbModel;
    update({ defaultStbModel: next });
  };

  const cycleStartScreen = () => {
    const idx = START_SCREENS.findIndex((s) => s.value === settings.startScreen);
    const next = START_SCREENS[(idx + 1) % START_SCREENS.length].value;
    update({ startScreen: next });
  };

  const handleTestProxy = async () => {
    const nextSettings = { ...settings, proxyBaseUrl: proxyDraft.trim() };
    onChange(nextSettings);
    setProxyStatus('checking');
    const result = await checkProxyHealth(nextSettings);
    setProxyStatus(result.ok ? 'ok' : 'err');
  };

  return (
    <div className="zen-fade-in mx-auto w-full max-w-4xl px-8 py-8 pb-16">
      <div className="mb-8">
        <h1 className="font-display text-3xl font-bold tracking-tight text-[#F4F1EA]">Settings</h1>
        <p className="mt-1.5 text-sm text-[#9E9B93]">
          Choose your playback engine, StalkerHek proxy pipeline, and HLS resolution mode.
        </p>
      </div>

      {/* Player Section */}
      <section className="mb-8">
        <h2 className="mb-3 px-1 text-xs font-semibold tracking-wider text-[#9E9B93]">
          Player
        </h2>
        <div className="overflow-hidden rounded-2xl border border-[#2B2823] bg-[#1C1A17] divide-y divide-[#2B2823]">
          {/* Dual Player Engine Selector */}
          <div className="flex flex-col gap-4 px-6 py-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#141311] text-[#D4AF37]">
                {settings.playerEngine === 'lg-hardware' ? (
                  <Cpu className="h-5 w-5" />
                ) : (
                  <Globe className="h-5 w-5" />
                )}
              </div>
              <div>
                <div className="text-base font-semibold text-[#F4F1EA]">Playback engine</div>
                <p className="mt-0.5 text-sm text-[#9E9B93]">
                  Both engines support Stalkerhek proxy and HLS Mode playlists.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 rounded-xl border border-[#2C2C2C] bg-[#141311] p-1 shrink-0">
              <button
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={() => update({ playerEngine: 'web' })}
                className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap ${
                  settings.playerEngine === 'web'
                    ? 'border border-[#D4AF37] bg-[#262215] text-[#D4AF37]'
                    : 'border border-transparent text-[#9E9B93] hover:text-[#F4F1EA]'
                }`}
              >
                <Globe className="h-4 w-4" />
                Web Player
              </button>
              <button
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={() => update({ playerEngine: 'lg-hardware' })}
                className={`flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap ${
                  settings.playerEngine === 'lg-hardware'
                    ? 'border border-[#D4AF37] bg-[#262215] text-[#D4AF37]'
                    : 'border border-transparent text-[#9E9B93] hover:text-[#F4F1EA]'
                }`}
              >
                <Cpu className="h-4 w-4" />
                LG Hardware
              </button>
            </div>
          </div>

          {/* Stalkerhek Toggle */}
          <button
            type="button"
            data-focusable="true"
            data-focus-scale="subtle"
            onClick={() => update({ stalkerhekEnabled: !settings.stalkerhekEnabled })}
            className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left transition-colors hover:bg-[#22201C]"
          >
            <div className="flex items-start gap-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#141311] text-[#D4AF37]">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <div className="text-base font-semibold text-[#F4F1EA]">Stalkerhek</div>
                <p className="mt-0.5 text-sm text-[#9E9B93]">
                  Proxies live and VOD streams with watchdog keepalives, safe redirects, and automatic token refresh.
                </p>
              </div>
            </div>
            <ZenSwitch checked={settings.stalkerhekEnabled} />
          </button>

          {/* HLS Mode Toggle */}
          <button
            type="button"
            data-focusable="true"
            data-focus-scale="subtle"
            onClick={() => update({ hlsModeEnabled: !settings.hlsModeEnabled })}
            className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left transition-colors hover:bg-[#22201C]"
          >
            <div className="flex items-start gap-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#141311] text-[#D4AF37]">
                <Radio className="h-5 w-5" />
              </div>
              <div>
                <div className="text-base font-semibold text-[#F4F1EA]">HLS mode</div>
                <p className="mt-0.5 text-sm text-[#9E9B93]">
                  Probes and rewrites live streams into verified .m3u8 HLS playlists with automatic TS fallback.
                </p>
              </div>
            </div>
            <ZenSwitch checked={settings.hlsModeEnabled} />
          </button>
        </div>
        <p className="mt-2.5 px-2 text-xs text-[#7A7872]">
          Web Player uses hls.js for adaptive streaming in any browser. LG Hardware routes streams through webOS&apos;s native SoC decoder with mediaOption hints.
        </p>
      </section>

      {/* General Section */}
      <section className="mb-8">
        <h2 className="mb-3 px-1 text-xs font-semibold tracking-wider text-[#9E9B93]">
          General
        </h2>
        <div className="overflow-hidden rounded-2xl border border-[#2B2823] bg-[#1C1A17] divide-y divide-[#2B2823]">
          {/* Default STB Model */}
          <button
            type="button"
            data-focusable="true"
            data-focus-scale="subtle"
            onClick={cycleStbModel}
            className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left transition-colors hover:bg-[#22201C]"
          >
            <div className="flex items-start gap-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#141311] text-[#D4AF37]">
                <Tv className="h-5 w-5" />
              </div>
              <div>
                <div className="text-base font-semibold text-[#F4F1EA]">Default STB device model</div>
                <p className="mt-0.5 text-sm text-[#9E9B93]">
                  Used when adding new Stalker portals (press OK to cycle).
                </p>
              </div>
            </div>
            <span className="shrink-0 font-mono text-sm font-semibold text-[#D4AF37]">
              {settings.defaultStbModel}
            </span>
          </button>

          {/* Start Screen */}
          <button
            type="button"
            data-focusable="true"
            data-focus-scale="subtle"
            onClick={cycleStartScreen}
            className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left transition-colors hover:bg-[#22201C]"
          >
            <div className="flex items-start gap-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#141311] text-[#D4AF37]">
                <Home className="h-5 w-5" />
              </div>
              <div>
                <div className="text-base font-semibold text-[#F4F1EA]">Start screen</div>
                <p className="mt-0.5 text-sm text-[#9E9B93]">
                  Screen shown first when ZenTV launches.
                </p>
              </div>
            </div>
            <span className="shrink-0 text-sm font-semibold capitalize text-[#D4AF37]">
              {settings.startScreen}
            </span>
          </button>
        </div>
      </section>

      {/* Proxy Service Section */}
      <section>
        <h2 className="mb-3 px-1 text-xs font-semibold tracking-wider text-[#9E9B93]">
          Proxy Service
        </h2>
        <div className="rounded-2xl border border-[#2B2823] bg-[#1C1A17] p-6">
          <div className="flex items-start gap-4">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#141311] text-[#D4AF37]">
              <Server className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-base font-semibold text-[#F4F1EA]">StalkerHek proxy URL</div>
              <p className="mt-0.5 text-sm text-[#9E9B93]">
                {onWebOs
                  ? 'On LG webOS, ZenTV automatically launches its bundled local service at http://127.0.0.1:17788.'
                  : 'Leave empty to use the built-in server proxy, or enter a custom proxy address.'}
              </p>

              <div className="mt-4 flex flex-col gap-3 sm:flex-row">
                <input
                  type="text"
                  value={proxyDraft}
                  onChange={(e) => setProxyDraft(e.target.value)}
                  placeholder={onWebOs ? 'http://127.0.0.1:17788' : 'Same origin (/api)'}
                  data-focusable="true"
                  className="min-w-0 flex-1 rounded-xl border border-[#2C2C2C] bg-[#131210] px-4 py-3 text-sm text-[#F4F1EA] placeholder-[#68655E]"
                />
                <button
                  type="button"
                  data-focusable="true"
                  data-focus-scale="subtle"
                  onClick={handleTestProxy}
                  className="flex items-center justify-center gap-2 rounded-xl border border-[#D4AF37] bg-[#262215] px-5 py-3 text-sm font-semibold text-[#D4AF37] whitespace-nowrap"
                >
                  <RefreshCw className={`h-4 w-4 ${proxyStatus === 'checking' ? 'animate-spin' : ''}`} />
                  Save &amp; Test
                </button>
              </div>

              {proxyStatus === 'ok' && (
                <p className="mt-3 flex items-center gap-2 text-xs text-[#D4AF37]">
                  <CheckCircle2 className="h-4 w-4" />
                  Proxy service is reachable and ready.
                </p>
              )}
              {proxyStatus === 'err' && (
                <p className="mt-3 flex items-center gap-2 text-xs text-[#E05353]">
                  <AlertCircle className="h-4 w-4" />
                  Could not reach proxy service at that address.
                </p>
              )}
            </div>
          </div>
          <div className="mt-5 flex items-center gap-2 border-t border-[#2B2823] pt-4 text-xs text-[#7A7872]">
            <Layers className="h-3.5 w-3.5" />
            <span>ZenTV for LG webOS</span>
            <span aria-hidden="true">·</span>
            <span>{onWebOs ? 'webOS TV Runtime' : 'Web Preview Runtime'}</span>
          </div>
        </div>
      </section>
    </div>
  );
};
