import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Plus,
  QrCode,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { HouseSettings, RoundingMode } from '../../../shared/types';
import { isSupportedImageFile, prepareReceiptForUpload } from '../../ocr/compress';
import {
  deleteDuitNowQr,
  fetchProtectedFileBlobUrl,
  updateHouseSettings,
  uploadDuitNowQr,
} from '../../lib/api';
import { extractErrorMessage } from './adminUtils';
import { AdminIntegrationsCards } from './AdminIntegrationsCards';

export interface AdminSettingsTabProps {
  settings: HouseSettings | null;
  onSettingsUpdated?: (updated: HouseSettings) => void;
}

const ROUNDING_OPTIONS: Array<{
  mode: RoundingMode;
  title: string;
  description: string;
}> = [
  {
    mode: 'smart',
    title: 'Smart (.33 kept, .38 → .40)',
    description:
      'Keeps clean fractions ending in 0–5 sen (like RM 33.33), rounds 6–9 sen up to the next 10 sen (like RM 20.78 → RM 20.80).',
  },
  {
    mode: 'exact',
    title: 'Exact sen',
    description: 'Rounds every split to the nearest 1 sen without rounding to 10 sen.',
  },
  {
    mode: 'round_up_10',
    title: 'Always round up 10 sen',
    description: 'Always rounds each person’s share up to the next 10 sen.',
  },
];

export function AdminSettingsTab({ settings, onSettingsUpdated }: AdminSettingsTabProps) {
  const [houseName, setHouseName] = useState('');
  const [payeeName, setPayeeName] = useState('');
  const [bankName, setBankName] = useState('');
  const [bankAccountNumber, setBankAccountNumber] = useState('');
  const [bankAccountLast4, setBankAccountLast4] = useState('');
  const [duitNowId, setDuitNowId] = useState('');
  const [payeeAliases, setPayeeAliases] = useState<string[]>([]);
  const [aliasDraft, setAliasDraft] = useState('');
  const [defaultRoundingMode, setDefaultRoundingMode] = useState<RoundingMode>('smart');
  const [dueDayOfMonth, setDueDayOfMonth] = useState(1);

  const [saving, setSaving] = useState(false);
  const [uploadingQr, setUploadingQr] = useState(false);
  const [deletingQr, setDeletingQr] = useState(false);
  const [qrPreviewUrl, setQrPreviewUrl] = useState<string | null>(null);
  const [loadingQrPreview, setLoadingQrPreview] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const qrInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!settings) return;
    setHouseName(settings.houseName || '');
    setPayeeName(settings.payeeName || '');
    setBankName(settings.bankName || '');
    setBankAccountNumber(settings.bankAccountNumber || '');
    setBankAccountLast4(settings.bankAccountLast4 || '');
    setDuitNowId(settings.duitNowId || '');
    setPayeeAliases(settings.payeeAliases ?? []);
    setDefaultRoundingMode(settings.defaultRoundingMode ?? 'smart');
    setDueDayOfMonth(settings.dueDayOfMonth || 1);
  }, [settings]);

  // Load protected DuitNow QR via authenticated Admin Bearer blob fetch
  useEffect(() => {
    const qrFileId = settings?.duitNowQrFileId;
    if (!qrFileId) {
      setQrPreviewUrl(null);
      setLoadingQrPreview(false);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;
    setLoadingQrPreview(true);

    void fetchProtectedFileBlobUrl(qrFileId, { asAdmin: true })
      .then(({ url }) => {
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        createdUrl = url;
        setQrPreviewUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrPreviewUrl(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingQrPreview(false);
      });

    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [settings?.duitNowQrFileId]);

  const addAliasesFromDraft = () => {
    const parts = aliasDraft
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    setPayeeAliases((prev) => {
      const existing = new Set(prev.map((p) => p.toLowerCase()));
      const merged = [...prev];
      for (const p of parts) {
        if (!existing.has(p.toLowerCase())) {
          existing.add(p.toLowerCase());
          merged.push(p);
        }
      }
      return merged;
    });
    setAliasDraft('');
  };

  const removeAlias = (alias: string) => {
    setPayeeAliases((prev) => prev.filter((a) => a !== alias));
  };

  const handleAccountNumberChange = (val: string) => {
    setBankAccountNumber(val);
    const digits = val.replace(/\D/g, '');
    if (digits.length >= 4 && !bankAccountLast4) {
      setBankAccountLast4(digits.slice(-4));
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setToast(null);

    if (!houseName.trim()) {
      setError('House name is required.');
      return;
    }
    if (!payeeName.trim()) {
      setError('Payee verification name is required.');
      return;
    }

    // Flush any pending alias text before saving
    const finalAliases = [...payeeAliases];
    if (aliasDraft.trim()) {
      const parts = aliasDraft
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const existing = new Set(finalAliases.map((a) => a.toLowerCase()));
      for (const p of parts) {
        if (!existing.has(p.toLowerCase())) {
          existing.add(p.toLowerCase());
          finalAliases.push(p);
        }
      }
      setPayeeAliases(finalAliases);
      setAliasDraft('');
    }

    const cleanLast4 = bankAccountLast4.replace(/\D/g, '').slice(-4);
    const clampedDueDay = Math.max(1, Math.min(28, Math.round(Number(dueDayOfMonth) || 1)));

    setSaving(true);
    try {
      const updated = await updateHouseSettings({
        houseName: houseName.trim(),
        payeeName: payeeName.trim(),
        payeeAliases: finalAliases,
        bankName: bankName.trim() || 'CIMB',
        bankAccountNumber: bankAccountNumber.trim(),
        bankAccountLast4: cleanLast4,
        duitNowId: duitNowId.trim(),
        defaultRoundingMode,
        dueDayOfMonth: clampedDueDay,
      });
      onSettingsUpdated?.(updated);
      setToast('Saved house settings.');
    } catch (err) {
      setError(extractErrorMessage(err, 'Failed to save settings.'));
    } finally {
      setSaving(false);
    }
  };

  const handleQrFileSelected = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setToast(null);

    if (!isSupportedImageFile(file)) {
      setError('Please upload a PNG, JPG, or WebP image for your DuitNow QR code.');
      if (qrInputRef.current) qrInputRef.current.value = '';
      return;
    }

    setUploadingQr(true);
    try {
      const compressed = await prepareReceiptForUpload(file, {
        maxWidth: 1000,
        maxHeight: 1600,
      });
      const updated = await uploadDuitNowQr({
        fileName: compressed.fileName,
        mimeType: compressed.mimeType,
        fileBase64: compressed.base64,
      });
      onSettingsUpdated?.(updated);
      setToast('Updated DuitNow QR code.');
    } catch (err) {
      setError(extractErrorMessage(err, 'Failed to upload DuitNow QR image.'));
    } finally {
      setUploadingQr(false);
      if (qrInputRef.current) qrInputRef.current.value = '';
    }
  };

  const handleDeleteQr = async () => {
    if (!window.confirm('Remove the uploaded DuitNow QR image from Bank num / QR?')) return;
    setDeletingQr(true);
    setError(null);
    setToast(null);
    try {
      const updated = await deleteDuitNowQr();
      onSettingsUpdated?.(updated);
      setToast('Removed DuitNow QR code.');
    } catch (err) {
      setError(extractErrorMessage(err, 'Failed to remove DuitNow QR code.'));
    } finally {
      setDeletingQr(false);
    }
  };

  const hasQrUploaded = Boolean(settings?.duitNowQrFileId || settings?.hasDuitNowQr);

  return (
    <div className="max-w-3xl space-y-6">
      {toast && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{toast}</span>
          </div>
          <button type="button" onClick={() => setToast(null)} className="hover:underline">
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-800"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button type="button" onClick={() => setError(null)} className="hover:underline">
            Dismiss
          </button>
        </div>
      )}

      {/* DuitNow QR Image Card */}
      <section className="rounded-xl border border-zinc-200 bg-white">
        <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-100 text-zinc-700">
              <QrCode className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-900">DuitNow QR Code</h2>
              <p className="text-xs text-zinc-500">
                Displayed inside &quot;Bank num / QR&quot; so housemates can save and scan in
                their banking app
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-col items-start gap-4 p-4 sm:flex-row sm:items-center sm:p-5">
          <div className="flex h-36 w-36 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-zinc-200 bg-zinc-50">
            {loadingQrPreview ? (
              <Loader2 className="h-5 w-5 animate-spin text-zinc-400" />
            ) : qrPreviewUrl ? (
              <img
                src={qrPreviewUrl}
                alt="House DuitNow QR"
                className="h-full w-full object-contain p-1.5"
              />
            ) : (
              <div className="px-3 text-center">
                <QrCode className="mx-auto h-7 w-7 text-zinc-300" />
                <p className="mt-1.5 text-[11px] text-zinc-400">
                  {hasQrUploaded ? 'QR uploaded' : 'No QR uploaded'}
                </p>
              </div>
            )}
          </div>

          <div className="space-y-2.5">
            <input
              ref={qrInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => handleQrFileSelected(e.target.files?.[0])}
              className="hidden"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => qrInputRef.current?.click()}
                disabled={uploadingQr || deletingQr}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-zinc-900 px-3.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
              >
                {uploadingQr ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>
                  {uploadingQr
                    ? 'Uploading...'
                    : hasQrUploaded
                      ? 'Replace QR Image'
                      : 'Upload DuitNow QR'}
                </span>
              </button>

              {hasQrUploaded && (
                <button
                  type="button"
                  onClick={handleDeleteQr}
                  disabled={deletingQr || uploadingQr}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                >
                  {deletingQr ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                  <span>Remove QR</span>
                </button>
              )}
            </div>
            <p className="text-xs text-zinc-500">
              Upload your pink/white DuitNow QR screenshot (PNG, JPG, or WebP). Images are
              automatically optimized before saving.
            </p>
          </div>
        </div>
      </section>

      {/* Main House & Verification Settings Form */}
      <form onSubmit={handleSave} className="space-y-6">
        {/* House & Billing Defaults */}
        <section className="rounded-xl border border-zinc-200 bg-white p-4 sm:p-5 space-y-4">
          <h2 className="text-sm font-semibold text-zinc-900">House &amp; Schedule</h2>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="set-house-name" className="block text-xs font-medium text-zinc-700">
                House Name
              </label>
              <input
                id="set-house-name"
                type="text"
                value={houseName}
                onChange={(e) => setHouseName(e.target.value)}
                placeholder="C-20-24"
                required
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="set-due-day" className="block text-xs font-medium text-zinc-700">
                Monthly Due Day (1–28)
              </label>
              <input
                id="set-due-day"
                type="number"
                min={1}
                max={28}
                value={dueDayOfMonth}
                onChange={(e) => setDueDayOfMonth(Number(e.target.value))}
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 tabular-money focus:border-zinc-900 focus:outline-none"
              />
            </div>
          </div>

          {/* Smart Rounding Mode Selector */}
          <div className="space-y-2 pt-1">
            <p className="text-xs font-medium text-zinc-700">Default Split Rounding Mode</p>
            <div className="space-y-2">
              {ROUNDING_OPTIONS.map((opt) => {
                const selected = defaultRoundingMode === opt.mode;
                return (
                  <label
                    key={opt.mode}
                    className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
                      selected
                        ? 'border-zinc-900 bg-zinc-50'
                        : 'border-zinc-200 bg-white hover:bg-zinc-50/50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="rounding-mode"
                      checked={selected}
                      onChange={() => setDefaultRoundingMode(opt.mode)}
                      className="mt-0.5 h-4 w-4 accent-zinc-900"
                    />
                    <div>
                      <p className="text-xs font-semibold text-zinc-900">{opt.title}</p>
                      <p className="mt-0.5 text-[11px] text-zinc-500">{opt.description}</p>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        </section>

        {/* Bank & Receipt Scanner Verification Settings */}
        <section className="rounded-xl border border-zinc-200 bg-white p-4 sm:p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900">
              Bank Details &amp; Receipt Scanner Verification
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Shown to housemates on &quot;Bank num / QR&quot; and matched automatically when
              scanning uploaded transfer receipts
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="set-payee" className="block text-xs font-medium text-zinc-700">
                Payee Verification Name
              </label>
              <input
                id="set-payee"
                type="text"
                value={payeeName}
                onChange={(e) => setPayeeName(e.target.value)}
                placeholder="Muhammad Aryan Aares"
                required
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="set-bank" className="block text-xs font-medium text-zinc-700">
                Bank Name
              </label>
              <input
                id="set-bank"
                type="text"
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                placeholder="CIMB"
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="set-acct" className="block text-xs font-medium text-zinc-700">
                Bank Account Number
              </label>
              <input
                id="set-acct"
                type="text"
                value={bankAccountNumber}
                onChange={(e) => handleAccountNumberChange(e.target.value)}
                placeholder="e.g. 7621 2345 6789"
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 font-mono text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="set-last4" className="block text-xs font-medium text-zinc-700">
                Account Last 4 Digits
              </label>
              <input
                id="set-last4"
                type="text"
                maxLength={4}
                inputMode="numeric"
                value={bankAccountLast4}
                onChange={(e) => setBankAccountLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="6789"
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 font-mono text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="set-duitnow" className="block text-xs font-medium text-zinc-700">
                DuitNow ID (Optional)
              </label>
              <input
                id="set-duitnow"
                type="text"
                value={duitNowId}
                onChange={(e) => setDuitNowId(e.target.value)}
                placeholder="Phone or proxy ID"
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
            </div>
          </div>

          {/* Payee Aliases Tag Editor */}
          <div>
            <label htmlFor="set-alias-input" className="block text-xs font-medium text-zinc-700">
              Payee Aliases (Truncated Bank Names)
            </label>
            <p className="mt-0.5 text-[11px] text-zinc-500">
              Banks often truncate long names on receipts (e.g. &quot;MUHAMMAD ARYAN A&quot;). Press
              Enter or comma to add an alias.
            </p>

            {payeeAliases.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {payeeAliases.map((alias) => (
                  <span
                    key={alias}
                    className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs font-medium text-zinc-700"
                  >
                    <span>{alias}</span>
                    <button
                      type="button"
                      onClick={() => removeAlias(alias)}
                      aria-label={`Remove alias ${alias}`}
                      className="rounded-full p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-800"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="mt-2 flex gap-2">
              <input
                id="set-alias-input"
                type="text"
                value={aliasDraft}
                onChange={(e) => setAliasDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ',') {
                    e.preventDefault();
                    addAliasesFromDraft();
                  }
                }}
                placeholder="Type alias and press Enter..."
                className="min-h-[40px] flex-1 rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
              <button
                type="button"
                onClick={addAliasesFromDraft}
                className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </div>
          </div>
        </section>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-zinc-900 px-5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            <span>{saving ? 'Saving...' : 'Save Settings'}</span>
          </button>
        </div>
      </form>

      <AdminIntegrationsCards />
    </div>
  );
}
