import React, { useEffect, useState } from 'react';
import { X, Server, Loader2, AlertCircle } from 'lucide-react';
import type { StalkerPortal } from '../types';
import { connectPortal } from '../lib/api';
import { focusFirstInScope } from '../lib/dpad';

interface AddPortalModalProps {
  open: boolean;
  editingPortal?: StalkerPortal | null;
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
  onClose,
  onSave,
}) => {
  const [name, setName] = useState('');
  const [portalUrl, setPortalUrl] = useState('');
  const [macAddress, setMacAddress] = useState('00:1A:79:');
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (editingPortal) {
      setName(editingPortal.name);
      setPortalUrl(editingPortal.portalUrl);
      setMacAddress(editingPortal.macAddress);
    } else {
      setName('');
      setPortalUrl('');
      setMacAddress('00:1A:79:');
    }
    setError(null);
    setTesting(false);
    const id = window.setTimeout(() => focusFirstInScope('[data-modal-initial="true"]'), 40);
    return () => window.clearTimeout(id);
  }, [open, editingPortal]);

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

    const cleanUrl = portalUrl.trim();
    const cleanMac = macAddress.trim().toUpperCase();
    if (!cleanUrl) {
      setError('Portal URL required.');
      return;
    }
    if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(cleanMac)) {
      setError('Invalid MAC address.');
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
      stbModel: editingPortal?.portalUrl === cleanUrl ? editingPortal.stbModel : undefined,
      createdAt: editingPortal?.createdAt || Date.now(),
    };

    setTesting(true);
    try {
      const auth = await connectPortal(basePortal);
      onSave(auth.portal);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection failed.');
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
      <div className="zen-fade-in w-full max-w-xl rounded-2xl border border-[#2B2823] bg-[#191714] p-8 shadow-2xl">
        <div className="mb-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#D4AF37]/30 bg-[#262215] text-[#D4AF37]">
              <Server className="h-5 w-5" />
            </div>
            <h2 className="font-display text-xl font-semibold text-[#F4F1EA]">
              {editingPortal ? 'Edit Portal' : 'Add Portal'}
            </h2>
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
              Portal Name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Portal"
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

          {error && (
            <div className="flex items-start gap-2.5 rounded-xl border border-[#E05353]/40 bg-[#2D1818] px-4 py-3 text-sm text-[#F4B4B4]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#E05353]" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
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
              {testing ? 'Connecting…' : editingPortal ? 'Save' : 'Connect'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
