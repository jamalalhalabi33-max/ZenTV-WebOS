import React, { useEffect, useState } from 'react';
import { Check, Folder, Globe, Tv, X } from 'lucide-react';
import type { FavoriteCategory, MatchSourceMode } from '../types';
import { isBackEvent, waitAndFocus } from '../lib/dpad';

interface MatchesSourceModalProps {
  open: boolean;
  currentMode: MatchSourceMode;
  currentCategoryId: string;
  favoriteCategories: FavoriteCategory[];
  onSave: (mode: MatchSourceMode, category: FavoriteCategory | null) => void;
  onClose: () => void;
}

export const MatchesSourceModal: React.FC<MatchesSourceModalProps> = ({
  open,
  currentMode,
  currentCategoryId,
  favoriteCategories,
  onSave,
  onClose,
}) => {
  const [selectedMode, setSelectedMode] = useState<MatchSourceMode>(currentMode);

  const liveFavCategories = favoriteCategories.filter((c) => c.mediaType === 'itv');

  useEffect(() => {
    if (!open) return;
    setSelectedMode(currentMode);
    waitAndFocus({
      selector:
        currentMode === 'bein_ar'
          ? '[data-source-opt="bein_ar"]'
          : '[data-source-opt="default"]',
      timeoutMs: 350,
    });
  }, [open, currentMode]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isBackEvent(e)) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      data-focus-scope="modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-6 backdrop-blur-sm"
    >
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-[#2B2823] bg-[#1C1A17] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#2B2823] px-6 py-4">
          <h2 className="font-display text-lg font-bold text-[#F4F1EA]">Match source</h2>
          <button
            type="button"
            data-focusable="true"
            data-focus-scale="subtle"
            onClick={onClose}
            aria-label="Close"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#2C2C2C] bg-[#141311] text-[#9E9B93]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          {/* Two Source Cards */}
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              data-focusable="true"
              data-focus-scale="subtle"
              data-source-opt="default"
              onClick={() => {
                setSelectedMode('default');
                onSave('default', null);
              }}
              className={`flex flex-col items-start gap-2.5 rounded-xl border p-4 text-left transition-colors ${
                selectedMode === 'default'
                  ? 'border-[#D4AF37] bg-[#262215] text-[#D4AF37]'
                  : 'border-[#2C2C2C] bg-[#141311] text-[#F4F1EA] hover:border-[#4A4126]'
              }`}
            >
              <Globe
                className={`h-5 w-5 ${
                  selectedMode === 'default' ? 'text-[#D4AF37]' : 'text-[#9E9B93]'
                }`}
              />
              <span className="text-sm font-bold">Default</span>
            </button>

            <button
              type="button"
              data-focusable="true"
              data-focus-scale="subtle"
              data-source-opt="bein_ar"
              onClick={() => setSelectedMode('bein_ar')}
              className={`flex flex-col items-start gap-2.5 rounded-xl border p-4 text-left transition-colors ${
                selectedMode === 'bein_ar'
                  ? 'border-[#D4AF37] bg-[#262215] text-[#D4AF37]'
                  : 'border-[#2C2C2C] bg-[#141311] text-[#F4F1EA] hover:border-[#4A4126]'
              }`}
            >
              <Tv
                className={`h-5 w-5 ${
                  selectedMode === 'bein_ar' ? 'text-[#D4AF37]' : 'text-[#9E9B93]'
                }`}
              />
              <span className="text-sm font-bold">beIN SPORTS</span>
            </button>
          </div>

          {/* Favorite Live TV Category Picker when beIN SPORTS mode is selected */}
          {selectedMode === 'bein_ar' && (
            <div className="space-y-2.5">
              <div className="text-xs font-semibold uppercase tracking-wide text-[#9E9B93]">
                Favorites category (beIN 1–9)
              </div>
              {liveFavCategories.length === 0 ? (
                <div className="rounded-xl border border-[#2B2823] bg-[#141311] px-4 py-5 text-center text-sm font-medium text-[#9E9B93]">
                  No favorite Live TV categories
                </div>
              ) : (
                <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                  {liveFavCategories.map((cat) => {
                    const active = cat.id === currentCategoryId;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        data-focusable="true"
                        data-focus-scale="subtle"
                        onClick={() => onSave('bein_ar', cat)}
                        className={`flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors ${
                          active
                            ? 'border-[#D4AF37] bg-[#262215]'
                            : 'border-[#2C2C2C] bg-[#141311] hover:border-[#4A4126]'
                        }`}
                      >
                        <Folder className="h-4 w-4 shrink-0 text-[#D4AF37]" />
                        <div className="min-w-0 flex-1">
                          <div
                            className={`font-arabic truncate text-sm font-bold ${
                              active ? 'text-[#D4AF37]' : 'text-[#F4F1EA]'
                            }`}
                          >
                            {cat.title}
                          </div>
                          <div className="truncate text-xs text-[#9E9B93]">{cat.portalName}</div>
                        </div>
                        {active && <Check className="h-4 w-4 shrink-0 text-[#D4AF37]" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end pt-1">
            <button
              type="button"
              data-focusable="true"
              data-focus-scale="subtle"
              onClick={onClose}
              className="rounded-xl border border-[#2C2C2C] bg-[#141311] px-5 py-2.5 text-sm font-semibold text-[#9E9B93] hover:text-[#F4F1EA]"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
