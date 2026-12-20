import React, { useEffect, useState } from 'react';
import {
  ChevronRight,
  Cpu,
  Globe,
  Radio,
  ShieldCheck,
  Tv,
} from 'lucide-react';
import type { AppSettings, FavoriteCategory } from '../types';
import { waitAndFocus } from '../lib/dpad';
import { MatchesSourceModal } from './MatchesSourceModal';
import { ZenSwitch } from './ZenSwitch';

interface SettingsViewProps {
  settings: AppSettings;
  favoriteCategories: FavoriteCategory[];
  onChange: (next: AppSettings) => void;
  onModalActiveChange?: (active: boolean) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  favoriteCategories,
  onChange,
  onModalActiveChange,
}) => {
  const [sourceModalOpen, setSourceModalOpen] = useState(false);

  useEffect(() => {
    onModalActiveChange?.(sourceModalOpen);
  }, [sourceModalOpen, onModalActiveChange]);

  const update = (patch: Partial<AppSettings>) => {
    onChange({ ...settings, ...patch });
  };

  const matchSourceLabel =
    settings.matchSourceMode === 'bein_ar' ? 'beIN SPORTS' : 'Default';
  const matchSourceSub =
    settings.matchSourceMode === 'bein_ar' && settings.beinFavoriteCategoryName
      ? settings.beinFavoriteCategoryName
      : '';

  return (
    <div className="zen-fade-in mx-auto w-full max-w-3xl px-8 py-9">
      <div className="mb-8">
        <h1 className="font-display text-3xl font-bold tracking-tight text-[#F4F1EA]">Settings</h1>
      </div>

      <div className="overflow-hidden rounded-2xl border border-[#2B2823] bg-[#1C1A17] divide-y divide-[#2B2823]">
        {/* Dual Player Engine Selector */}
        <div className="flex flex-col gap-4 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#141311] text-[#D4AF37]">
              {settings.playerEngine === 'lg-hardware' ? (
                <Cpu className="h-5 w-5" />
              ) : (
                <Globe className="h-5 w-5" />
              )}
            </div>
            <div className="text-base font-semibold text-[#F4F1EA]">Playback engine</div>
          </div>

          <div className="flex items-center gap-2 rounded-xl border border-[#2C2C2C] bg-[#141311] p-1 shrink-0">
            <button
              type="button"
              data-focusable="true"
              data-focus-default="true"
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
          className="flex w-full items-center justify-between gap-4 px-6 py-4 text-left transition-colors hover:bg-[#22201C]"
        >
          <div className="flex items-center gap-4">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#141311] text-[#D4AF37]">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div className="text-base font-semibold text-[#F4F1EA]">Stalkerhek</div>
          </div>
          <ZenSwitch checked={settings.stalkerhekEnabled} />
        </button>

        {/* HLS Mode Toggle */}
        <button
          type="button"
          data-focusable="true"
          data-focus-scale="subtle"
          onClick={() => update({ hlsModeEnabled: !settings.hlsModeEnabled })}
          className="flex w-full items-center justify-between gap-4 px-6 py-4 text-left transition-colors hover:bg-[#22201C]"
        >
          <div className="flex items-center gap-4">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#141311] text-[#D4AF37]">
              <Radio className="h-5 w-5" />
            </div>
            <div className="text-base font-semibold text-[#F4F1EA]">HLS mode</div>
          </div>
          <ZenSwitch checked={settings.hlsModeEnabled} />
        </button>

        {/* Match Source (Default / beIN SPORTS Mode) */}
        <button
          type="button"
          data-focusable="true"
          data-focus-key="settings:match-source"
          data-focus-scale="subtle"
          onClick={() => setSourceModalOpen(true)}
          className="flex w-full items-center justify-between gap-4 px-6 py-4 text-left transition-colors hover:bg-[#22201C]"
        >
          <div className="flex min-w-0 items-center gap-4">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#141311] text-[#D4AF37]">
              <Tv className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="text-base font-semibold text-[#F4F1EA]">Match source</div>
              {matchSourceSub && (
                <div className="font-arabic truncate text-xs text-[#9E9B93]">{matchSourceSub}</div>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 text-sm font-semibold text-[#D4AF37]">
            <span>{matchSourceLabel}</span>
            <ChevronRight className="h-4 w-4 text-[#9E9B93]" />
          </div>
        </button>
      </div>

      <MatchesSourceModal
        open={sourceModalOpen}
        currentMode={settings.matchSourceMode || 'default'}
        currentCategoryId={settings.beinFavoriteCategoryId || ''}
        favoriteCategories={favoriteCategories}
        onSave={(mode, category) => {
          setSourceModalOpen(false);
          update({
            matchSourceMode: mode,
            beinFavoriteCategoryId: category ? category.id : settings.beinFavoriteCategoryId,
            beinFavoriteCategoryName: category ? category.title : settings.beinFavoriteCategoryName,
          });
          waitAndFocus({ focusKey: 'settings:match-source', selector: 'main [data-focus-default="true"]' });
        }}
        onClose={() => {
          setSourceModalOpen(false);
          waitAndFocus({ focusKey: 'settings:match-source', selector: 'main [data-focus-default="true"]' });
        }}
      />
    </div>
  );
};
