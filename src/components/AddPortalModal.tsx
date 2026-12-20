import React, { useEffect, useState } from 'react';
import { X, Server, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import type { AppSettings, StalkerPortal, StbModel } from '../types';
import { STB_PROFILES } from '../types';
import { connectPortal } from '../lib/api';
import { focusFirstInScope } from '../lib/dpad';

interface AddPortalModalProps {
  open: boolean;
  editingPortal?: StalkerPortal | null;
  settings: AppSettings;
  onClose: () => void;
  onSave: (portal: StalkerPortal) => void;
}

function formatMacInput(raw: string): string {
  const hex = raw.replace(/[^0-9a-fA-F]/g, '').toUpperCase().slice(0, 12);
  const groups = hex.match(/.{1,2}/g) || [];
  return groups.join(':');
}

function makePortalId(): string {
  return `portal_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export const AddPortalModal: React.FC<AddPortalModalProps> = ({
  open,
  editingPortal,
  settings,
  onClose,
  onSave,
}) => {
  const [name, setName] = useState('');
  const [portalUrl, setPortalUrl] = useState('');
  const [macAddress, setMacAddress] = useState('00:1A:79:');
  const [stbModel, setStbModel] = useState<StbModel>(settings.defaultStbModel);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (editingPortal) {
      setName(editingPortal.name);
      setPortalUrl(editingPortal.portalUrl);
      setMacAddress(editingPortal.macAddress);
      setStbModel(editingPortal.stbModel);
    } else {
      setName('');
      setPortalUrl('');
      setMacAddress('00:1A:79:');
      setStbModel(settings.defaultStbModel);
    }
    setError(null);
    setSuccessMsg(null);
    setTesting(false);
    const id = window.setTimeout(() => focusFirstInScope('[data-modal-initial="true"]'), 40);
    return () => window.clearTimeout(id);
  }, [open, editingPortal, settings.defaultStbModel]);

  if (!open) return null;

  const deriveNameFromUrl = (url: string) => {
    try {
      const normalized = /^https?:\/\//i.test(url) ? url : `http://${url}`;
      const u = new URL(normalized);
      return u.hostname.replace(/^www\./i, '');
    } catch {
      return 'Stalker Portal';
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    const cleanUrl = portalUrl.trim();
    const cleanMac = macAddress.trim().toUpperCase();
    if (!cleanUrl) {
      setError('Enter the Stalker Portal URL.');
      return;
    }
    if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(cleanMac)) {
      setError('Enter a full MAC address (00:1A:79:XX:XX:XX).');
      return;
    }

    const basePortal: StalkerPortal = {
      id: editingPortal?.id || makePortalId(),
      name: name.trim() || deriveNameFromUrl(cleanUrl),
      portalUrl: /^https?:\/\//i.test(cleanUrl) ? cleanUrl : `http://${cleanUrl}`,
      endpointUrl: editingPortal?.portalUrl === cleanUrl ? editingPortal.endpointUrl : null,
      macAddress: cleanMac,
      serialNumber: editingPortal?.macAddress === cleanMac ? editingPortal.serialNumber : '',
      deviceId: editingPortal?.macAddress === cleanMac ? editingPortal.deviceId : '',
      lastToken: editingPortal?.macAddress === cleanMac ? editingPortal.lastToken : null,
      stbModel,
      createdAt: editingPortal?.createdAt || Date.now(),
    };

    setTesting(true);
    try {
      const auth = await connectPortal(basePortal, settings);
      setSuccessMsg(`Connected via ${auth.portal.stbModel}`);
      onSave(auth.portal);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not authenticate with portal.');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div
      data-focus-scope="modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget && !testing) onClose();
      }}
    >
      <div className="zen-fade-in w-full max-w-2xl rounded-2xl border border-[#2B2823] bg-[#191714] p-8 shadow-2xl">
        <div className="mb-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#D4AF37]/30 bg-[#262215] text-[#D4AF37]">
              <Server className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display text-xl font-semibold text-[#F4F1EA]">
                {editingPortal ? 'Edit Stalker Portal' : 'Add Stalker Portal'}
              </h2>
              <p className="mt-0.5 text-sm text-[#9E9B93]">
                Connect using portal address, MAC address, and STB profile.
              </p>
            </div>
          </div>
          <button
            type="button"
            data-focusable="true"
            data-focus-scale="subtle"
            onClick={onClose}
            aria-label="Close"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#2C2C2C] bg-[#1E1E1E] text-[#9E9B93] hover:text-[#F4F1EA]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          <div>
            <label className="mb-1.5 block text-sm font-medium text-[#D5D1C8]">
              Portal Name <span className="text-[#7A7872]">(optional)</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Living Room Portal"
              data-focusable="true"
              data-modal-initial="true"
              className="w-full rounded-xl border border-[#2C2C2C] bg-[#131210] px-4 py-3.5 text-base text-[#F4F1EA] placeholder-[#68655E]"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-[#D5D1C8]">Portal URL</label>
            <input
              type="text"
              value={portalUrl}
              onChange={(e) => setPortalUrl(e.target.value)}
              placeholder="http://portal.example.com/c/"
              data-focusable="true"
              className="w-full rounded-xl border border-[#2C2C2C] bg-[#131210] px-4 py-3.5 text-base text-[#F4F1EA] placeholder-[#68655E]"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-[#D5D1C8]">MAC Address</label>
            <input
              type="text"
              value={macAddress}
              onChange={(e) => setMacAddress(formatMacInput(e.target.value))}
              placeholder="00:1A:79:XX:XX:XX"
              data-focusable="true"
              className="w-full rounded-xl border border-[#2C2C2C] bg-[#131210] px-4 py-3.5 font-mono text-base tracking-wider text-[#F4F1EA] placeholder-[#68655E]"
            />
          </div>

          <div>
            <label className="mb-2 block text-sm font-medium text-[#D5D1C8]">STB Device Model</label>
            <div className="grid grid-cols-5 gap-2.5">
              {STB_PROFILES.map((profile) => {
                const selected = stbModel === profile.model;
                return (
                  <button
                    key={profile.model}
                    type="button"
                    data-focusable="true"
                    data-focus-scale="subtle"
                    onClick={() => setStbModel(profile.model)}
                    className={`rounded-xl border px-3 py-2.5 text-sm font-semibold transition-colors ${
                      selected
                        ? 'border-[#D4AF37] bg-[#262215] text-[#D4AF37]'
                        : 'border-[#2C2C2C] bg-[#1E1E1E] text-[#9E9B93] hover:text-[#F4F1EA]'
                    }`}
                  >
                    {profile.label}
                  </button>
                );
              })}
            </div>
          </div>

          {error && (
            <div className="flex items-start gap-2.5 rounded-xl border border-[#E05353]/40 bg-[#2D1818] px-4 py-3 text-sm text-[#F4B4B4]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#E05353]" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="flex items-center gap-2.5 rounded-xl border border-[#D4AF37]/40 bg-[#262215] px-4 py-3 text-sm text-[#F4F1EA]">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#D4AF37]" />
              <span>{successMsg}</span>
            </div>
          )}

          <div className="flex items-center justify-between gap-4 pt-2">
            <button
              type="button"
              data-focusable="true"
              data-focus-scale="subtle"
              disabled={testing}
              onClick={() => {
                const cleanUrl = portalUrl.trim();
                const cleanMac = macAddress.trim().toUpperCase();
                if (!cleanUrl || !/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(cleanMac)) {
                  setError('Enter a valid Portal URL and MAC address first.');
                  return;
                }
                onSave({
                  id: editingPortal?.id || makePortalId(),
                  name: name.trim() || deriveNameFromUrl(cleanUrl),
                  portalUrl: /^https?:\/\//i.test(cleanUrl) ? cleanUrl : `http://${cleanUrl}`,
                  endpointUrl: editingPortal?.endpointUrl || null,
                  macAddress: cleanMac,
                  serialNumber: editingPortal?.serialNumber || '',
                  deviceId: editingPortal?.deviceId || '',
                  lastToken: editingPortal?.lastToken || null,
                  stbModel,
                  createdAt: editingPortal?.createdAt || Date.now(),
                });
                onClose();
              }}
              className="rounded-xl border border-[#2C2C2C] bg-[#1E1E1E] px-5 py-3 text-sm font-medium text-[#9E9B93] hover:text-[#F4F1EA]"
            >
              Save without testing
            </button>

            <div className="flex items-center gap-3">
              <button
                type="button"
                data-focusable="true"
                data-focus-scale="subtle"
                onClick={onClose}
                className="rounded-xl border border-[#2C2C2C] bg-[#1E1E1E] px-5 py-3 text-sm font-medium text-[#F4F1EA]"
              >
                Cancel
              </button>
              <button
                type="submit"
                data-focusable="true"
                data-focus-scale="subtle"
                disabled={testing}
                className="flex items-center gap-2 rounded-xl border border-[#D4AF37] bg-[#D4AF37] px-6 py-3 text-sm font-bold text-[#121212] disabled:opacity-60"
              >
                {testing && <Loader2 className="h-4 w-4 animate-spin" />}
                {testing ? 'Connecting…' : editingPortal ? 'Save & Reconnect' : 'Connect & Save'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
