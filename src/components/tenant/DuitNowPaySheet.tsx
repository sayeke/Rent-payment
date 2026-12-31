import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { Check, Copy, Download, Loader2, Lock, QrCode } from 'lucide-react';
import { formatRm } from '../../../shared/money';
import type { HouseSettings, Sen } from '../../../shared/types';
import { fetchProtectedFileBlobUrl } from '../../lib/api';
import { ModalSheet } from '../shared/ModalSheet';
import { MoneyText } from '../shared/MoneyText';
import { copyTextToClipboard } from './tenantHelpers';

export interface DuitNowPaySheetProps {
  open: boolean;
  onClose: () => void;
  settings: HouseSettings;
  amountSen?: Sen | null;
  tenantToken?: string | null;
  asAdmin?: boolean;
}

interface CopyRowProps {
  id: string;
  label: string;
  value: string;
  copyValue?: string;
  mono?: boolean;
  copiedKey: string | null;
  onCopy: (id: string, value: string) => void;
}

function CopyDetailRow({
  id,
  label,
  value,
  copyValue,
  mono = false,
  copiedKey,
  onCopy,
}: CopyRowProps): ReactElement {
  const isCopied = copiedKey === id;
  return (
    <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">{label}</p>
        <p
          className={`mt-0.5 truncate text-sm font-medium text-[#18181B] ${
            mono ? 'font-mono tracking-tight' : ''
          }`}
        >
          {value}
        </p>
      </div>
      <button
        type="button"
        onClick={() => onCopy(id, copyValue ?? value)}
        className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-xs font-medium transition-colors ${
          isCopied
            ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]'
            : 'border-[#E4E4E7] bg-white text-[#18181B] hover:bg-[#F4F4F5]'
        }`}
      >
        {isCopied ? (
          <>
            <Check className="h-3.5 w-3.5" />
            <span>Copied</span>
          </>
        ) : (
          <>
            <Copy className="h-3.5 w-3.5 text-zinc-500" />
            <span>Copy</span>
          </>
        )}
      </button>
    </div>
  );
}

function getExtensionFromMime(mime?: string | null): string {
  const normalized = (mime || '').toLowerCase();
  if (normalized.includes('png')) return 'png';
  if (normalized.includes('webp')) return 'webp';
  if (normalized.includes('jpeg') || normalized.includes('jpg')) return 'jpg';
  return 'png';
}

export function DuitNowPaySheet({
  open,
  onClose,
  settings,
  amountSen,
  tenantToken,
  asAdmin,
}: DuitNowPaySheetProps): ReactElement | null {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [qrBlobUrl, setQrBlobUrl] = useState<string | null>(null);
  const [qrMimeType, setQrMimeType] = useState<string | null>(null);
  const [loadingQr, setLoadingQr] = useState(false);
  const [savingQr, setSavingQr] = useState(false);
  const [qrSaved, setQrSaved] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);

  const canFetchProtectedQr = Boolean(settings.duitNowQrFileId);
  const hasPrivatePayoutDetails = Boolean(
    settings.payeeName?.trim() ||
      settings.bankAccountNumber?.trim() ||
      settings.duitNowId?.trim() ||
      settings.duitNowQrFileId,
  );

  // Fetch protected DuitNow QR via header-authenticated blob URL and revoke cleanly on cleanup
  useEffect(() => {
    if (!open) {
      setCopiedKey(null);
      setQrSaved(false);
      setQrError(null);
      setQrBlobUrl(null);
      setQrMimeType(null);
      setLoadingQr(false);
      return;
    }

    const fileId = settings.duitNowQrFileId;
    if (!fileId || !canFetchProtectedQr) {
      setQrBlobUrl(null);
      setQrMimeType(null);
      setLoadingQr(false);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;
    setLoadingQr(true);
    setQrError(null);

    fetchProtectedFileBlobUrl(fileId, { asAdmin, tenantToken })
      .then((res) => {
        if (cancelled) {
          URL.revokeObjectURL(res.url);
          return;
        }
        createdUrl = res.url;
        setQrBlobUrl(res.url);
        setQrMimeType(res.mimeType || settings.duitNowQrMimeType || null);
        setLoadingQr(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setQrError(err instanceof Error ? err.message : 'Unable to load DuitNow QR image.');
        setLoadingQr(false);
      });

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [open, settings.duitNowQrFileId, settings.duitNowQrMimeType, canFetchProtectedQr, asAdmin, tenantToken]);

  const handleCopy = useCallback(async (key: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 2000);
    }
  }, []);

  const handleSaveQr = useCallback(async () => {
    if (!qrBlobUrl) return;
    setSavingQr(true);
    setQrError(null);
    setQrSaved(false);

    try {
      const ext = getExtensionFromMime(qrMimeType || settings.duitNowQrMimeType);
      const safeHouse = (settings.houseName || 'C-20-24')
        .replace(/[^a-zA-Z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const filename = `DuitNow-QR-${safeHouse || 'House'}.${ext}`;

      const anchor = document.createElement('a');
      anchor.href = qrBlobUrl;
      anchor.download = filename;
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);

      setQrSaved(true);
      window.setTimeout(() => setQrSaved(false), 3000);
    } catch (err: unknown) {
      setQrError(err instanceof Error ? err.message : 'Failed to save QR image.');
    } finally {
      setSavingQr(false);
    }
  }, [qrBlobUrl, qrMimeType, settings.duitNowQrMimeType, settings.houseName]);

  if (!open) return null;

  const hasExactAmount = typeof amountSen === 'number' && Number.isFinite(amountSen) && amountSen > 0;
  const plainAmountCopy = hasExactAmount
    ? formatRm(amountSen, { showCurrency: false, thousandsSeparator: false })
    : '';

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Bank & QR"
      subtitle={`${settings.houseName} · Transfer details`}
      maxWidthClass="sm:max-w-md"
    >
      <div className="space-y-4">
        {/* Exact amount quick-copy banner */}
        {hasExactAmount ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-4 py-3">
            <div>
              <p className="text-[11px] font-medium tracking-wide text-zinc-500 uppercase">
                Exact Amount Due
              </p>
              <MoneyText
                sen={amountSen}
                mutedPrefix
                className="mt-0.5 block text-2xl font-semibold tracking-tight text-[#18181B]"
              />
            </div>
            <button
              type="button"
              onClick={() => void handleCopy('amount', plainAmountCopy)}
              className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3.5 text-xs font-medium transition-colors ${
                copiedKey === 'amount'
                  ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]'
                  : 'border-[#E4E4E7] bg-white text-[#18181B] hover:bg-[#F4F4F5]'
              }`}
            >
              {copiedKey === 'amount' ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5 text-zinc-500" />
                  <span>Copy Amount</span>
                </>
              )}
            </button>
          </div>
        ) : null}

        {/* Public summary when no payout details have been configured yet */}
        {!hasPrivatePayoutDetails ? (
          <div className="space-y-3">
            <div className="rounded-lg border border-[#E8E8E8] bg-[#F9FAFB] p-4">
              <div className="flex items-start gap-3">
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-[#E8E8E8] bg-white text-[#5F6368]">
                  <Lock className="h-4 w-4" />
                </span>
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold text-[#111111]">
                    {settings.hasDuitNowQr
                      ? 'DuitNow QR is uploaded (loading details…)'
                      : 'Payment details not configured yet'}
                  </p>
                  <p className="text-xs leading-relaxed text-[#5F6368]">
                    Ask the house admin to add bank transfer details or upload a DuitNow QR code in
                    Admin Settings.
                  </p>
                </div>
              </div>
            </div>

            <div className="overflow-hidden rounded-lg border border-[#E8E8E8] bg-white">
              <div className="border-b border-[#E8E8E8] bg-[#F9FAFB] px-3.5 py-2">
                <p className="text-xs font-semibold text-[#111111]">House Bank Summary</p>
              </div>
              <div className="divide-y divide-[#F1F2F3] px-3.5 text-xs">
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-[#5F6368]">Bank</span>
                  <span className="font-medium text-[#111111]">{settings.bankName || '—'}</span>
                </div>
                {settings.bankAccountLast4?.trim() ? (
                  <div className="flex items-center justify-between py-2.5">
                    <span className="text-[#5F6368]">Account ending</span>
                    <span className="font-medium text-[#111111] tabular-money">
                      •••• {settings.bankAccountLast4.trim()}
                    </span>
                  </div>
                ) : null}
                <div className="flex items-center justify-between py-2.5">
                  <span className="text-[#5F6368]">DuitNow QR</span>
                  <span className="font-medium text-[#111111]">
                    {settings.hasDuitNowQr ? 'Loading…' : 'Not uploaded yet'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* DuitNow QR Image Block */}
            {settings.duitNowQrFileId && canFetchProtectedQr ? (
              <div className="rounded-2xl border border-[#E4E4E7] bg-[#FAFAFA] p-4">
                <div className="flex items-center justify-between gap-2 pb-3">
                  <div className="flex items-center gap-2">
                    <QrCode className="h-4 w-4 text-zinc-600" />
                    <span className="text-xs font-semibold text-[#18181B]">DuitNow QR</span>
                  </div>
                  <span className="text-[11px] text-zinc-500">Scan or import in bank app</span>
                </div>

                {loadingQr ? (
                  <div className="mx-auto flex h-[220px] max-w-[260px] flex-col items-center justify-center gap-2 rounded-xl border border-[#E4E4E7] bg-white text-zinc-500">
                    <Loader2 className="h-5 w-5 animate-spin" />
                    <span className="text-xs">Loading DuitNow QR…</span>
                  </div>
                ) : qrBlobUrl ? (
                  <>
                    <div className="mx-auto flex max-w-[260px] items-center justify-center overflow-hidden rounded-xl border border-[#E4E4E7] bg-white p-2.5">
                      <img
                        src={qrBlobUrl}
                        alt={`DuitNow QR for ${settings.payeeName || settings.houseName}`}
                        className="max-h-[260px] w-full object-contain"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleSaveQr()}
                      disabled={savingQr}
                      className={`mt-3.5 inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-medium transition-colors ${
                        qrSaved
                          ? 'border border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]'
                          : 'bg-[#18181B] text-white hover:bg-zinc-800'
                      } disabled:opacity-60`}
                    >
                      {savingQr ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>Preparing QR…</span>
                        </>
                      ) : qrSaved ? (
                        <>
                          <Check className="h-4 w-4" />
                          <span>QR Saved</span>
                        </>
                      ) : (
                        <>
                          <Download className="h-4 w-4" />
                          <span>Save QR to Photos</span>
                        </>
                      )}
                    </button>

                    <p className="mt-2 text-center text-[11px] text-zinc-500">
                      Save to gallery, then tap “Scan from Gallery” in your banking app.
                    </p>
                  </>
                ) : (
                  <p className="rounded-xl border border-[#FECDD3] bg-[#FFF1F2] px-3 py-2.5 text-center text-xs text-[#BE123C]">
                    {qrError || 'Unable to display DuitNow QR image.'}
                  </p>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-3 rounded-xl border border-dashed border-[#E4E4E7] bg-[#FAFAFA] px-4 py-3 text-xs text-zinc-500">
                <QrCode className="h-4 w-4 shrink-0 text-zinc-400" />
                <span>No DuitNow QR uploaded yet — use the bank transfer details below.</span>
              </div>
            )}

            {/* 1-tap Copy Bank & DuitNow Details */}
            <div className="overflow-hidden rounded-2xl border border-[#E4E4E7] bg-white">
              <div className="border-b border-[#E4E4E7] bg-[#FAFAFA] px-3.5 py-2">
                <p className="text-xs font-semibold text-[#18181B]">Transfer Details</p>
              </div>
              <div className="divide-y divide-[#E4E4E7]">
                {settings.payeeName?.trim() ? (
                  <CopyDetailRow
                    id="payee"
                    label="Recipient Name"
                    value={settings.payeeName.trim()}
                    copiedKey={copiedKey}
                    onCopy={(k, v) => void handleCopy(k, v)}
                  />
                ) : null}
                <CopyDetailRow
                  id="bank"
                  label="Bank"
                  value={settings.bankName || '—'}
                  copiedKey={copiedKey}
                  onCopy={(k, v) => void handleCopy(k, v)}
                />
                {settings.bankAccountNumber?.trim() ? (
                  <CopyDetailRow
                    id="account"
                    label="Account Number"
                    value={settings.bankAccountNumber.trim()}
                    copyValue={settings.bankAccountNumber.replace(/\s+/g, '')}
                    mono
                    copiedKey={copiedKey}
                    onCopy={(k, v) => void handleCopy(k, v)}
                  />
                ) : null}
                {settings.duitNowId?.trim() ? (
                  <CopyDetailRow
                    id="duitnow_id"
                    label="DuitNow ID"
                    value={settings.duitNowId.trim()}
                    copyValue={settings.duitNowId.trim()}
                    mono
                    copiedKey={copiedKey}
                    onCopy={(k, v) => void handleCopy(k, v)}
                  />
                ) : null}
                {hasExactAmount ? (
                  <CopyDetailRow
                    id="amount_row"
                    label="Amount (MYR)"
                    value={formatRm(amountSen)}
                    copyValue={plainAmountCopy}
                    mono
                    copiedKey={copiedKey}
                    onCopy={(k, v) => void handleCopy(k, v)}
                  />
                ) : null}
              </div>
            </div>

            <p className="text-center text-xs text-zinc-500">
              After paying, upload your bank receipt (PDF or screenshot) so your balance can be
              confirmed.
            </p>
          </>
        )}
      </div>
    </ModalSheet>
  );
}
