import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactElement } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FileText,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { formatRm, rmToSen, senToRm } from '../../../shared/money';
import type {
  BillingCycle,
  CreateSubmissionRequest,
  HouseSettings,
  OcrDuplicateMatch,
  OcrVerificationSummary,
  PaymentSubmission,
  Sen,
  TenantStatement,
} from '../../../shared/types';
import { submitTenantReceipt, submitTenantReceiptById } from '../../lib/api';
import {
  computeFileSha256,
  runClientReceiptOcr,
  terminateOcrWorker,
  type OcrProgressStage,
  type OcrProgressUpdate,
} from '../../ocr/clientOcr';
import {
  formatBytesHuman,
  isPdfFile,
  prepareReceiptForUpload,
  type CompressedReceiptFile,
} from '../../ocr/compress';
import {
  detectDuplicateSubmission,
  type DuplicateCheckRecord,
  type ReceiptParseConfig,
} from '../../ocr/parser';
import { ModalSheet } from '../shared/ModalSheet';
import { MoneyText } from '../shared/MoneyText';
import { StatusPill } from '../shared/StatusPill';

export interface ReceiptUploadSheetProps {
  open: boolean;
  onClose: () => void;
  tenantId?: string;
  token?: string;
  cycle: BillingCycle;
  statement: TenantStatement;
  settings: HouseSettings;
  existingSubmissions: PaymentSubmission[];
  onSubmitted?: (submission: PaymentSubmission) => void;
}

type UploadPhase = 'idle' | 'scanning' | 'preview' | 'submitting' | 'submitted';

interface PreparedScanState {
  prepared: CompressedReceiptFile;
  fileSha256: string;
  summary: OcrVerificationSummary;
  previewImageUrl: string | null;
}

function getFriendlyProgressMessage(update: OcrProgressUpdate): string {
  const stageMap: Record<OcrProgressStage, string> = {
    hashing: 'Checking receipt file…',
    extracting_pdf: 'Reading bank PDF receipt…',
    rendering_pdf: 'Scanning PDF receipt page…',
    preprocessing: 'Preparing receipt image…',
    loading_ocr: 'Starting receipt scanner…',
    recognizing: update.message.includes('%')
      ? update.message.replace(/OCR/gi, 'scanner')
      : 'Reading receipt details…',
    parsing: 'Checking amount, recipient & reference…',
    done: 'Receipt scan complete',
  };
  return stageMap[update.stage] ?? 'Scanning receipt…';
}

function buildFallbackSummary(expectedDueSen: Sen, isPdf: boolean): OcrVerificationSummary {
  return {
    sourceKind: isPdf ? 'pdf_text' : 'image_ocr',
    amountSen: null,
    amountConfidence: 'none',
    amountCandidates: [],
    transactionStatus: 'UNKNOWN',
    statusKeywordsMatched: [],
    payeeNameExtracted: null,
    payeeMatchStatus: 'NOT_FOUND',
    payeeMatchScore: 0,
    payeeMatchedVia: 'none',
    detectedBank: null,
    bankMatched: null,
    referenceId: null,
    normalizedReferenceId: null,
    transactionDateIso: null,
    transactionDateRaw: null,
    rawTextSnippet: '',
    expectedDueSen,
    amountMatchStatus: 'UNREADABLE',
    differenceSen: null,
    remainingAfterPaymentSen: null,
    duplicateCheck: {
      isDuplicate: false,
      matchType: 'NONE',
    },
    isOldReceipt: false,
    warnings: ['Receipt scanner could not read this file automatically — admin will review it manually.'],
    needsManualReview: true,
    scannedAt: new Date().toISOString(),
  };
}

function formatDuplicateWarning(dup: OcrDuplicateMatch): string {
  const matchReason =
    dup.matchType === 'BOTH'
      ? 'exact file & Reference ID'
      : dup.matchType === 'FILE_HASH'
        ? 'exact same receipt file'
        : 'same Reference ID';
  const who = dup.matchedTenantName ? ` (${dup.matchedTenantName}` : '';
  const when = dup.matchedCycleId
    ? `${who ? ', ' : ' ('}${dup.matchedCycleId})`
    : who
      ? ')'
      : '';
  return `Possible duplicate receipt: matches a previous submission via ${matchReason}${when}.`;
}

function mergePreparedDuplicateCheck(
  summary: OcrVerificationSummary,
  preparedDup: OcrDuplicateMatch,
): OcrVerificationSummary {
  const existing = summary.duplicateCheck;
  const hasHashMatch =
    existing.matchType === 'FILE_HASH' ||
    existing.matchType === 'BOTH' ||
    preparedDup.matchType === 'FILE_HASH' ||
    preparedDup.matchType === 'BOTH';
  const hasRefMatch =
    existing.matchType === 'REFERENCE_ID' ||
    existing.matchType === 'BOTH' ||
    preparedDup.matchType === 'REFERENCE_ID' ||
    preparedDup.matchType === 'BOTH';

  if (!hasHashMatch && !hasRefMatch) {
    return summary;
  }

  const matchType: OcrDuplicateMatch['matchType'] =
    hasHashMatch && hasRefMatch ? 'BOTH' : hasHashMatch ? 'FILE_HASH' : 'REFERENCE_ID';
  const source = preparedDup.isDuplicate ? preparedDup : existing;
  const mergedDuplicateCheck: OcrDuplicateMatch = {
    isDuplicate: true,
    matchType,
    matchedSubmissionId: source.matchedSubmissionId ?? existing.matchedSubmissionId ?? null,
    matchedCycleId: source.matchedCycleId ?? existing.matchedCycleId ?? null,
    matchedTenantName: source.matchedTenantName ?? existing.matchedTenantName ?? null,
    matchedSubmittedAt: source.matchedSubmittedAt ?? existing.matchedSubmittedAt ?? null,
  };

  const warningText = formatDuplicateWarning(mergedDuplicateCheck);
  const existingDupIdx = summary.warnings.findIndex((w) =>
    w.startsWith('Possible duplicate receipt:'),
  );
  const nextWarnings = [...summary.warnings];
  if (existingDupIdx >= 0) {
    nextWarnings[existingDupIdx] = warningText;
  } else {
    nextWarnings.push(warningText);
  }

  return {
    ...summary,
    duplicateCheck: mergedDuplicateCheck,
    warnings: nextWarnings,
  };
}

export function ReceiptUploadSheet({
  open,
  onClose,
  tenantId,
  token,
  cycle,
  statement,
  settings,
  existingSubmissions,
  onSubmitted,
}: ReceiptUploadSheetProps): ReactElement | null {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scanRunIdRef = useRef(0);

  const [phase, setPhase] = useState<UploadPhase>('idle');
  const [progress, setProgress] = useState<OcrProgressUpdate>({
    stage: 'hashing',
    percent: 0,
    message: 'Preparing receipt…',
  });
  const [scanState, setScanState] = useState<PreparedScanState | null>(null);
  const [declaredAmountInput, setDeclaredAmountInput] = useState('');
  const [tenantNote, setTenantNote] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submittedRecord, setSubmittedRecord] = useState<PaymentSubmission | null>(null);

  const expectedDueSen = useMemo(() => {
    if (statement.balanceSen > 0) return statement.balanceSen;
    return Math.max(0, statement.totalDueSen);
  }, [statement.balanceSen, statement.totalDueSen]);

  const duplicateRecords = useMemo<DuplicateCheckRecord[]>(
    () =>
      existingSubmissions.map((sub) => ({
        id: sub.id,
        status: sub.status,
        fileSha256: sub.fileSha256,
        referenceId: sub.ocrResult?.referenceId ?? null,
        ocrResult: {
          referenceId: sub.ocrResult?.referenceId ?? null,
          normalizedReferenceId: sub.ocrResult?.normalizedReferenceId ?? null,
        },
        cycleId: sub.cycleId,
        tenantName: sub.tenantName,
        submittedAt: sub.submittedAt,
      })),
    [existingSubmissions],
  );

  const revokePreviewUrl = useCallback((state: PreparedScanState | null) => {
    if (state?.previewImageUrl) {
      URL.revokeObjectURL(state.previewImageUrl);
    }
  }, []);

  const resetAll = useCallback(() => {
    scanRunIdRef.current += 1;
    setScanState((prev) => {
      revokePreviewUrl(prev);
      return null;
    });
    setPhase('idle');
    setDeclaredAmountInput('');
    setTenantNote('');
    setErrorMessage(null);
    setSubmittedRecord(null);
    setProgress({ stage: 'hashing', percent: 0, message: 'Preparing receipt…' });
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [revokePreviewUrl]);

  useEffect(() => {
    if (!open) {
      resetAll();
      void terminateOcrWorker();
    }
  }, [open, resetAll]);

  useEffect(() => {
    return () => {
      void terminateOcrWorker();
    };
  }, []);

  const handleFilePicked = useCallback(
    async (file: File) => {
      const runId = scanRunIdRef.current + 1;
      scanRunIdRef.current = runId;

      setScanState((prev) => {
        revokePreviewUrl(prev);
        return null;
      });
      setErrorMessage(null);
      setSubmittedRecord(null);
      setPhase('scanning');
      setProgress({
        stage: 'hashing',
        percent: 8,
        message: 'Validating & preparing receipt…',
      });

      let previewImageUrl: string | null = null;
      if (!isPdfFile(file) && file.type.startsWith('image/')) {
        previewImageUrl = URL.createObjectURL(file);
      }

      try {
        // 1. Validate PDF size or compress image and compute SHA-256 of the exact upload bytes
        const prepared = await prepareReceiptForUpload(file);
        const preparedSha256 = await computeFileSha256(prepared.bytes);
        if (scanRunIdRef.current !== runId) {
          if (previewImageUrl) URL.revokeObjectURL(previewImageUrl);
          return;
        }

        // 2. Run client-side receipt scanner on the crisp original file
        const parseConfig: ReceiptParseConfig = {
          expectedPayeeName: settings.payeeName?.trim() || '',
          payeeAliases: settings.payeeAliases,
          expectedBankName: settings.bankName,
          bankAccountLast4: settings.bankAccountLast4,
          expectedDueSen,
          billingCycleId: cycle.id,
        };

        let summary: OcrVerificationSummary;

        try {
          const ocrResult = await runClientReceiptOcr(file, parseConfig, {
            expectedDueSen,
            existingSubmissions: duplicateRecords,
            onProgress: (update) => {
              if (scanRunIdRef.current === runId) {
                setProgress({
                  ...update,
                  message: getFriendlyProgressMessage(update),
                });
              }
            },
          });
          summary = ocrResult.summary;
        } catch {
          // Never block tenant submission if the client-side scanner fails on an unusual file.
          summary = buildFallbackSummary(expectedDueSen, isPdfFile(file));
        }

        // 3. Re-check duplicates using preparedSha256 (matches stored compressed upload hash)
        const preparedDup = detectDuplicateSubmission(
          {
            fileSha256: preparedSha256,
            referenceId: summary.referenceId,
          },
          duplicateRecords,
        );
        summary = mergePreparedDuplicateCheck(summary, preparedDup);

        if (scanRunIdRef.current !== runId) {
          if (previewImageUrl) URL.revokeObjectURL(previewImageUrl);
          return;
        }

        setScanState({
          prepared,
          fileSha256: preparedSha256,
          summary,
          previewImageUrl,
        });

        if (summary.amountSen != null && summary.amountSen > 0) {
          setDeclaredAmountInput(senToRm(summary.amountSen).toFixed(2));
        } else {
          setDeclaredAmountInput('');
        }

        setPhase('preview');
      } catch (err: unknown) {
        if (previewImageUrl) URL.revokeObjectURL(previewImageUrl);
        if (scanRunIdRef.current !== runId) return;
        setErrorMessage(
          err instanceof Error && err.message
            ? err.message
            : 'Could not prepare this receipt file. Please choose a PNG, JPG, WebP, or PDF receipt.',
        );
        setPhase('idle');
      }
    },
    [
      cycle.id,
      duplicateRecords,
      expectedDueSen,
      revokePreviewUrl,
      settings.bankAccountLast4,
      settings.bankName,
      settings.payeeAliases,
      settings.payeeName,
    ],
  );

  const handleInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (file) {
        void handleFilePicked(file);
      }
      event.target.value = '';
    },
    [handleFilePicked],
  );

  const handleSubmit = useCallback(async () => {
    if (!scanState) return;
    setErrorMessage(null);

    let declaredAmountSen: Sen | null = null;
    const trimmedAmount = declaredAmountInput.trim();
    if (trimmedAmount) {
      try {
        const parsedSen = rmToSen(trimmedAmount);
        if (parsedSen <= 0) {
          setErrorMessage('Entered amount must be greater than RM 0.00, or leave it blank.');
          return;
        }
        declaredAmountSen = parsedSen;
      } catch {
        setErrorMessage('Please enter a valid Ringgit amount (e.g. 572.30), or leave it blank.');
        return;
      }
    }

    setPhase('submitting');
    try {
      const payload: CreateSubmissionRequest = {
        cycleId: cycle.id,
        fileName: scanState.prepared.fileName,
        mimeType: scanState.prepared.mimeType,
        fileSizeBytes: scanState.prepared.sizeBytes,
        fileSha256: scanState.fileSha256,
        fileBase64: scanState.prepared.base64,
        declaredAmountSen,
        tenantNote: tenantNote.trim() || undefined,
        ocrResult: scanState.summary,
      };

      const response = tenantId
        ? await submitTenantReceiptById(tenantId, payload)
        : token
          ? await submitTenantReceipt(token, payload)
          : (() => {
              throw new Error('Missing housemate profile for receipt submission.');
            })();
      setSubmittedRecord(response.submission);
      setPhase('submitted');
      onSubmitted?.(response.submission);
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error && err.message
          ? err.message
          : 'Could not submit your receipt right now. Please try again.',
      );
      setPhase('preview');
    }
  }, [cycle.id, declaredAmountInput, onSubmitted, scanState, tenantId, tenantNote, token]);

  if (!open) return null;

  const summary = scanState?.summary;
  const amountBadgeInfo = (() => {
    if (!summary) return null;
    switch (summary.amountMatchStatus) {
      case 'EXACT_MATCH':
        return {
          label: 'Exact match',
          tone: 'border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]',
          detail: 'Matches your remaining balance due',
        };
      case 'PARTIAL': {
        const leftover =
          summary.remainingAfterPaymentSen != null && summary.remainingAfterPaymentSen > 0
            ? `${formatRm(summary.remainingAfterPaymentSen)} will remain after confirmation`
            : 'Partial payment detected';
        return {
          label: 'Partial payment',
          tone: 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]',
          detail: leftover,
        };
      }
      case 'OVERPAY': {
        const extra =
          summary.differenceSen != null && summary.differenceSen > 0
            ? `+${formatRm(summary.differenceSen)} above remaining due`
            : 'Above remaining due';
        return {
          label: 'Overpayment',
          tone: 'border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]',
          detail: extra,
        };
      }
      default:
        return {
          label: 'Could not read amount',
          tone: 'border-[#FECDD3] bg-[#FFF1F2] text-[#BE123C]',
          detail: 'Enter the amount below or submit for manual check',
        };
    }
  })();

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Upload Payment Receipt"
      subtitle={`${cycle.label} · Remaining due ${formatRm(expectedDueSen)}`}
      maxWidthClass="sm:max-w-lg"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,application/pdf"
        onChange={handleInputChange}
        className="sr-only"
      />

      {phase === 'submitted' && submittedRecord ? (
        <div className="space-y-5 py-3 text-center">
          <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full border border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]">
            <CheckCircle2 className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-base font-semibold text-[#18181B]">
              Sent — waiting for admin confirmation
            </h3>
            <p className="mx-auto max-w-sm text-sm text-zinc-600">
              Your receipt for <span className="font-medium text-[#18181B]">{cycle.label}</span> has
              been received. Your balance updates as soon as the house admin confirms the transfer.
            </p>
          </div>

          <div className="rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] p-3.5 text-left text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-500">File</span>
              <span className="truncate font-medium text-[#18181B]">
                {submittedRecord.fileName || 'Payment receipt'}
              </span>
            </div>
            {(submittedRecord.declaredAmountSen ?? submittedRecord.ocrResult?.amountSen) != null ? (
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-zinc-500">Receipt amount</span>
                <MoneyText
                  sen={(submittedRecord.declaredAmountSen ?? submittedRecord.ocrResult?.amountSen)!}
                  className="font-semibold text-[#18181B]"
                />
              </div>
            ) : null}
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-zinc-500">Status</span>
              <StatusPill status={submittedRecord.status} compact />
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-[#18181B] px-4 text-sm font-medium text-white transition-colors hover:bg-zinc-800"
          >
            Done
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {errorMessage ? (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-[#FECDD3] bg-[#FFF1F2] px-3.5 py-3 text-xs text-[#BE123C]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          ) : null}

          {/* Idle file selector */}
          {phase === 'idle' ? (
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex min-h-[152px] w-full flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-zinc-300 bg-[#FAFAFA] px-4 py-6 text-center transition-colors hover:border-[#18181B] hover:bg-[#F4F4F5]"
              >
                <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[#E4E4E7] bg-white text-[#18181B]">
                  <Upload className="h-5 w-5" />
                </span>
                <div>
                  <p className="text-sm font-semibold text-[#18181B]">
                    Choose Receipt (PNG, JPG, or PDF)
                  </p>
                  <p className="mt-1 text-xs text-zinc-500">
                    Bank e-receipt PDFs and transfer screenshots are scanned automatically before
                    sending.
                  </p>
                </div>
              </button>

              {settings.payeeName || settings.bankName ? (
                <p className="text-center text-xs text-zinc-500">
                  Expected recipient:{' '}
                  <span className="font-medium text-zinc-700">
                    {settings.payeeName || 'House Admin'}
                  </span>
                  {settings.bankName ? ` · ${settings.bankName}` : ''}
                </p>
              ) : null}
            </div>
          ) : null}

          {/* Inline scan progress */}
          {phase === 'scanning' ? (
            <div className="rounded-2xl border border-[#E4E4E7] bg-[#FAFAFA] p-5">
              <div className="flex items-center gap-3">
                <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[#18181B]" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-[#18181B]">{progress.message}</p>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    Checking amount, recipient name, bank & reference ID
                  </p>
                </div>
                <span className="text-xs font-semibold text-zinc-600 tabular-nums">
                  {Math.max(5, Math.min(100, Math.round(progress.percent)))}%
                </span>
              </div>
              <div className="mt-3.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200">
                <div
                  className="h-full rounded-full bg-[#111111] transition-[width] duration-300"
                  style={{ width: `${Math.max(8, Math.min(100, progress.percent))}%` }}
                />
              </div>
            </div>
          ) : null}

          {/* Scan preview & submit form */}
          {(phase === 'preview' || phase === 'submitting') && scanState && summary ? (
            <div className="space-y-4">
              {/* Selected file strip */}
              <div className="flex items-center gap-3 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] p-3">
                {scanState.previewImageUrl ? (
                  <img
                    src={scanState.previewImageUrl}
                    alt="Selected receipt preview"
                    className="h-12 w-12 shrink-0 rounded-lg border border-[#E4E4E7] bg-white object-cover"
                  />
                ) : (
                  <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[#E4E4E7] bg-white text-zinc-600">
                    {scanState.prepared.mimeType === 'application/pdf' ? (
                      <FileText className="h-5 w-5" />
                    ) : (
                      <ImageIcon className="h-5 w-5" />
                    )}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-[#18181B]">
                    {scanState.prepared.fileName}
                  </p>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    {formatBytesHuman(scanState.prepared.sizeBytes)}
                    {scanState.prepared.wasCompressed ? ' · Optimized' : ''}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={phase === 'submitting'}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-[#E4E4E7] bg-white px-3 text-xs font-medium text-[#18181B] hover:bg-[#F4F4F5] disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Change</span>
                </button>
              </div>

              {/* Pre-submit Receipt Scan Preview */}
              <div className="overflow-hidden rounded-2xl border border-[#E4E4E7] bg-white">
                <div className="flex items-center justify-between border-b border-[#E4E4E7] bg-[#FAFAFA] px-3.5 py-2.5">
                  <span className="text-xs font-semibold text-[#18181B]">Receipt Scan Preview</span>
                  <span className="text-[11px] text-zinc-500">Admin verifies manually</span>
                </div>

                <div className="divide-y divide-[#E4E4E7] text-xs">
                  {/* Amount check */}
                  <div className="flex items-start justify-between gap-3 px-3.5 py-3">
                    <div className="min-w-0">
                      <p className="text-zinc-500">Detected Amount</p>
                      <p className="mt-0.5 text-base font-semibold text-[#18181B] tabular-nums">
                        {summary.amountSen != null ? (
                          <MoneyText sen={summary.amountSen} />
                        ) : (
                          <span className="text-sm font-medium text-zinc-500">Not detected</span>
                        )}
                      </p>
                      {amountBadgeInfo ? (
                        <p className="mt-0.5 text-[11px] text-zinc-500">{amountBadgeInfo.detail}</p>
                      ) : null}
                    </div>
                    {amountBadgeInfo ? (
                      <span
                        className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${amountBadgeInfo.tone}`}
                      >
                        {amountBadgeInfo.label}
                      </span>
                    ) : null}
                  </div>

                  {/* Payee check */}
                  <div className="flex items-start justify-between gap-3 px-3.5 py-3">
                    <div className="min-w-0">
                      <p className="text-zinc-500">Recipient</p>
                      <p className="mt-0.5 truncate font-medium text-[#18181B]">
                        {summary.payeeNameExtracted || 'Not detected on receipt'}
                      </p>
                      {settings.payeeName ? (
                        <p className="mt-0.5 text-[11px] text-zinc-500">
                          Expected: {settings.payeeName}
                        </p>
                      ) : null}
                    </div>
                    <StatusPill status={summary.payeeMatchStatus} compact />
                  </div>

                  {/* Bank check */}
                  <div className="flex items-center justify-between gap-3 px-3.5 py-3">
                    <div className="min-w-0">
                      <p className="text-zinc-500">Bank</p>
                      <p className="mt-0.5 font-medium text-[#18181B]">
                        {summary.detectedBank || 'Not detected'}
                      </p>
                    </div>
                    {summary.bankMatched === true ? (
                      <span className="rounded-full border border-[#A7F3D0] bg-[#ECFDF5] px-2.5 py-0.5 text-[11px] font-medium text-[#047857]">
                        Matches {settings.bankName}
                      </span>
                    ) : summary.bankMatched === false ? (
                      <span className="rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-0.5 text-[11px] font-medium text-[#B45309]">
                        Expected {settings.bankName}
                      </span>
                    ) : (
                      <span className="rounded-full border border-[#E4E4E7] bg-[#F4F4F5] px-2.5 py-0.5 text-[11px] font-medium text-zinc-600">
                        Manual check
                      </span>
                    )}
                  </div>

                  {/* Ref ID & Date */}
                  {summary.referenceId || summary.transactionDateRaw ? (
                    <div className="grid grid-cols-1 gap-2 px-3.5 py-3 sm:grid-cols-2">
                      {summary.referenceId ? (
                        <div className="min-w-0">
                          <p className="text-zinc-500">Reference ID</p>
                          <p className="mt-0.5 truncate font-mono text-xs font-medium text-[#18181B]">
                            {summary.referenceId}
                          </p>
                        </div>
                      ) : null}
                      {summary.transactionDateRaw ? (
                        <div className="min-w-0">
                          <p className="text-zinc-500">Receipt Date</p>
                          <p className="mt-0.5 truncate font-medium text-[#18181B]">
                            {summary.transactionDateRaw}
                          </p>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Warnings banner — informative, NEVER blocks submission */}
              {summary.warnings.length > 0 ||
              summary.transactionStatus === 'FAILED_OR_PENDING' ||
              summary.duplicateCheck.isDuplicate ? (
                <div
                  className={`rounded-xl border px-3.5 py-3 text-xs ${
                    summary.transactionStatus === 'FAILED_OR_PENDING' ||
                    summary.duplicateCheck.isDuplicate
                      ? 'border-[#FECDD3] bg-[#FFF1F2] text-[#BE123C]'
                      : 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]'
                  }`}
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <div className="min-w-0 space-y-1">
                      <p className="font-semibold">Heads up before sending</p>
                      <ul className="list-disc space-y-0.5 pl-4">
                        {summary.warnings.map((warning, idx) => (
                          <li key={idx}>{warning}</li>
                        ))}
                        {summary.warnings.length === 0 &&
                        summary.transactionStatus === 'FAILED_OR_PENDING' ? (
                          <li>Receipt appears to show a pending or unsuccessful transfer.</li>
                        ) : null}
                        {summary.warnings.length === 0 && summary.duplicateCheck.isDuplicate ? (
                          <li>A receipt with the same file or reference ID was already uploaded.</li>
                        ) : null}
                      </ul>
                      <p className="pt-1 text-[11px] opacity-85">
                        You can still submit — these notes are shown to the house admin for manual
                        review.
                      </p>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Optional declared amount + note */}
              <div className="space-y-3">
                <div>
                  <label
                    htmlFor="tenant-declared-amount"
                    className="block text-xs font-medium text-zinc-700"
                  >
                    Amount transferred (RM){' '}
                    <span className="font-normal text-zinc-400">
                      {summary.amountSen == null ? '— recommended if scanner missed it' : '— optional'}
                    </span>
                  </label>
                  <input
                    id="tenant-declared-amount"
                    type="text"
                    inputMode="decimal"
                    value={declaredAmountInput}
                    disabled={phase === 'submitting'}
                    onChange={(e) => setDeclaredAmountInput(e.target.value)}
                    placeholder={senToRm(expectedDueSen).toFixed(2)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-[#E4E4E7] bg-white px-3.5 text-sm text-[#18181B] tabular-nums placeholder:text-zinc-400 focus:border-[#18181B] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="tenant-receipt-note"
                    className="block text-xs font-medium text-zinc-700"
                  >
                    Note for admin <span className="font-normal text-zinc-400">— optional</span>
                  </label>
                  <textarea
                    id="tenant-receipt-note"
                    rows={2}
                    maxLength={280}
                    value={tenantNote}
                    disabled={phase === 'submitting'}
                    onChange={(e) => setTenantNote(e.target.value)}
                    placeholder="e.g. Paid RM 400 first, balance on Friday"
                    className="mt-1 w-full rounded-xl border border-[#E4E4E7] bg-white px-3.5 py-2.5 text-sm text-[#18181B] placeholder:text-zinc-400 focus:border-[#18181B] focus:outline-none"
                  />
                </div>
              </div>

              {/* Submit CTA */}
              <button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={phase === 'submitting'}
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#18181B] px-4 text-sm font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-60"
              >
                {phase === 'submitting' ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Sending for review…</span>
                  </>
                ) : (
                  <span>Submit for Admin Review</span>
                )}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </ModalSheet>
  );
}
