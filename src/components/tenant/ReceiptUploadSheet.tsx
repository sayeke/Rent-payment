import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ReactElement,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FileText,
  Image as ImageIcon,
  Loader2,
  Plus,
  Trash2,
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

const MAX_BATCH_RECEIPTS = 5;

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

interface QueuedReceiptItem {
  localId: string;
  prepared: CompressedReceiptFile;
  fileSha256: string;
  summary: OcrVerificationSummary;
  previewImageUrl: string | null;
  declaredAmountInput: string;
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
    warnings: [
      'Receipt scanner could not read this file automatically. Admin will review it manually.',
    ],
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

function getEffectiveItemAmountSen(item: QueuedReceiptItem): Sen | null {
  const trimmed = item.declaredAmountInput.trim();
  if (trimmed) {
    try {
      const parsed = rmToSen(trimmed);
      if (parsed > 0) return parsed;
    } catch {
      // Fall back to OCR amount until input is valid
    }
  }
  return item.summary.amountSen != null && item.summary.amountSen > 0
    ? item.summary.amountSen
    : null;
}

function getAmountBadgeInfo(
  summary: OcrVerificationSummary,
): { label: string; tone: string; detail: string } {
  switch (summary.amountMatchStatus) {
    case 'EXACT_MATCH':
      return {
        label: 'Exact match',
        tone: 'bg-[#DCFCE7] text-[#14532D]',
        detail: 'Matches your remaining balance due',
      };
    case 'PARTIAL': {
      const leftover =
        summary.remainingAfterPaymentSen != null && summary.remainingAfterPaymentSen > 0
          ? `${formatRm(summary.remainingAfterPaymentSen)} will remain after confirmation`
          : 'Partial payment detected';
      return {
        label: 'Partial payment',
        tone: 'bg-[#FEF3C7] text-[#92400E]',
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
        tone: 'bg-[#DCFCE7] text-[#14532D]',
        detail: extra,
      };
    }
    default:
      return {
        label: 'Could not read amount',
        tone: 'bg-[#FEE2E2] text-[#991B1B]',
        detail: 'Enter the amount below or submit for manual check',
      };
  }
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
  const itemsRef = useRef<QueuedReceiptItem[]>([]);

  const [phase, setPhase] = useState<UploadPhase>('idle');
  const [items, setItems] = useState<QueuedReceiptItem[]>([]);
  const [scanLabel, setScanLabel] = useState('');
  const [progress, setProgress] = useState<OcrProgressUpdate>({
    stage: 'hashing',
    percent: 0,
    message: 'Preparing receipt…',
  });
  const [tenantNote, setTenantNote] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submittedRecords, setSubmittedRecords] = useState<PaymentSubmission[]>([]);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  const expectedDueSen = useMemo(() => {
    if (statement.balanceSen > 0) return statement.balanceSen;
    return Math.max(0, statement.totalDueSen);
  }, [statement.balanceSen, statement.totalDueSen]);

  const baseDuplicateRecords = useMemo<DuplicateCheckRecord[]>(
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

  const revokeUrls = useCallback((list: readonly QueuedReceiptItem[]) => {
    for (const item of list) {
      if (item.previewImageUrl) {
        URL.revokeObjectURL(item.previewImageUrl);
      }
    }
  }, []);

  const resetAll = useCallback(() => {
    scanRunIdRef.current += 1;
    revokeUrls(itemsRef.current);
    setItems([]);
    setScanLabel('');
    setPhase('idle');
    setTenantNote('');
    setErrorMessage(null);
    setSubmittedRecords([]);
    setProgress({ stage: 'hashing', percent: 0, message: 'Preparing receipt…' });
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [revokeUrls]);

  useEffect(() => {
    if (!open) {
      resetAll();
      void terminateOcrWorker();
    }
  }, [open, resetAll]);

  useEffect(() => {
    return () => {
      revokeUrls(itemsRef.current);
      void terminateOcrWorker();
    };
  }, [revokeUrls]);

  const handleFilesPicked = useCallback(
    async (pickedFiles: File[]) => {
      if (pickedFiles.length === 0) return;

      const remainingSlots = MAX_BATCH_RECEIPTS - itemsRef.current.length;
      if (remainingSlots <= 0) {
        setErrorMessage(`You can upload up to ${MAX_BATCH_RECEIPTS} receipts at a time.`);
        return;
      }

      const filesToProcess = pickedFiles.slice(0, remainingSlots);
      const skippedCount = pickedFiles.length - filesToProcess.length;

      const runId = scanRunIdRef.current + 1;
      scanRunIdRef.current = runId;

      setErrorMessage(
        skippedCount > 0
          ? `Only the first ${filesToProcess.length} receipt${filesToProcess.length === 1 ? '' : 's'} were added (max ${MAX_BATCH_RECEIPTS} per upload).`
          : null,
      );
      setPhase('scanning');

      const parseConfig: ReceiptParseConfig = {
        expectedPayeeName: settings.payeeName?.trim() || '',
        payeeAliases: settings.payeeAliases,
        expectedBankName: settings.bankName,
        bankAccountLast4: settings.bankAccountLast4,
        expectedDueSen,
        billingCycleId: cycle.id,
      };

      const batchErrors: string[] = [];
      const runningDuplicates: DuplicateCheckRecord[] = [
        ...baseDuplicateRecords,
        ...itemsRef.current.map((queued) => ({
          id: queued.localId,
          status: 'PENDING_REVIEW' as const,
          fileSha256: queued.fileSha256,
          referenceId: queued.summary.referenceId ?? null,
          ocrResult: {
            referenceId: queued.summary.referenceId ?? null,
            normalizedReferenceId: queued.summary.normalizedReferenceId ?? null,
          },
          cycleId: cycle.id,
          tenantName: 'this upload batch',
          submittedAt: queued.summary.scannedAt,
        })),
      ];

      let addedCount = 0;

      for (let i = 0; i < filesToProcess.length; i += 1) {
        if (scanRunIdRef.current !== runId) return;

        const file = filesToProcess[i];
        setScanLabel(
          filesToProcess.length > 1
            ? `Scanning receipt ${i + 1} of ${filesToProcess.length}: ${file.name}`
            : `Scanning ${file.name}`,
        );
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
          const prepared = await prepareReceiptForUpload(file);
          const preparedSha256 = await computeFileSha256(prepared.bytes);
          if (scanRunIdRef.current !== runId) {
            if (previewImageUrl) URL.revokeObjectURL(previewImageUrl);
            return;
          }

          let summary: OcrVerificationSummary;
          try {
            const ocrResult = await runClientReceiptOcr(file, parseConfig, {
              expectedDueSen,
              existingSubmissions: runningDuplicates,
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
            summary = buildFallbackSummary(expectedDueSen, isPdfFile(file));
          }

          const preparedDup = detectDuplicateSubmission(
            {
              fileSha256: preparedSha256,
              referenceId: summary.referenceId,
            },
            runningDuplicates,
          );
          summary = mergePreparedDuplicateCheck(summary, preparedDup);

          if (scanRunIdRef.current !== runId) {
            if (previewImageUrl) URL.revokeObjectURL(previewImageUrl);
            return;
          }

          const newItem: QueuedReceiptItem = {
            localId: `rcpt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            prepared,
            fileSha256: preparedSha256,
            summary,
            previewImageUrl,
            declaredAmountInput:
              summary.amountSen != null && summary.amountSen > 0
                ? senToRm(summary.amountSen).toFixed(2)
                : '',
          };

          runningDuplicates.push({
            id: newItem.localId,
            status: 'PENDING_REVIEW',
            fileSha256: preparedSha256,
            referenceId: summary.referenceId ?? null,
            ocrResult: {
              referenceId: summary.referenceId ?? null,
              normalizedReferenceId: summary.normalizedReferenceId ?? null,
            },
            cycleId: cycle.id,
            tenantName: 'this upload batch',
            submittedAt: summary.scannedAt,
          });

          addedCount += 1;
          setItems((prev) => [...prev, newItem]);
        } catch (err: unknown) {
          if (previewImageUrl) URL.revokeObjectURL(previewImageUrl);
          if (scanRunIdRef.current !== runId) return;
          const msg =
            err instanceof Error && err.message
              ? err.message
              : 'Could not read this file. Choose a PNG, JPG, WebP, or PDF receipt.';
          batchErrors.push(`${file.name}: ${msg}`);
        }
      }

      if (scanRunIdRef.current !== runId) return;

      if (batchErrors.length > 0) {
        setErrorMessage((prev) => (prev ? `${prev} ${batchErrors.join(' ')}` : batchErrors.join(' ')));
      }

      setScanLabel('');
      setPhase(itemsRef.current.length > 0 || addedCount > 0 ? 'preview' : 'idle');
    },
    [
      baseDuplicateRecords,
      cycle.id,
      expectedDueSen,
      settings.bankAccountLast4,
      settings.bankName,
      settings.payeeAliases,
      settings.payeeName,
    ],
  );

  const handleInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const files = event.target.files ? Array.from(event.target.files) : [];
      event.target.value = '';
      if (files.length > 0) {
        void handleFilesPicked(files);
      }
    },
    [handleFilesPicked],
  );

  const handleRemoveItem = useCallback((localId: string) => {
    setItems((prev) => {
      const target = prev.find((i) => i.localId === localId);
      if (target?.previewImageUrl) {
        URL.revokeObjectURL(target.previewImageUrl);
      }
      const next = prev.filter((i) => i.localId !== localId);
      if (next.length === 0) {
        setPhase('idle');
      }
      return next;
    });
  }, []);

  const handleUpdateAmount = useCallback((localId: string, value: string) => {
    setItems((prev) =>
      prev.map((item) =>
        item.localId === localId ? { ...item, declaredAmountInput: value } : item,
      ),
    );
  }, []);

  const combinedTotalSen = useMemo<Sen>(() => {
    let total = 0;
    for (const item of items) {
      const amt = getEffectiveItemAmountSen(item);
      if (amt != null) total += amt;
    }
    return total;
  }, [items]);

  const combinedDiffSen = useMemo(() => combinedTotalSen - expectedDueSen, [
    combinedTotalSen,
    expectedDueSen,
  ]);

  const handleSubmit = useCallback(async () => {
    const currentItems = itemsRef.current;
    if (currentItems.length === 0) return;
    setErrorMessage(null);

    // 1. Validate all declared amount inputs upfront before sending any request
    const parsedAmounts = new Map<string, Sen | null>();
    for (const item of currentItems) {
      const trimmed = item.declaredAmountInput.trim();
      if (!trimmed) {
        parsedAmounts.set(item.localId, null);
        continue;
      }
      try {
        const parsedSen = rmToSen(trimmed);
        if (parsedSen <= 0) {
          setErrorMessage(
            `Entered amount for "${item.prepared.fileName}" must be greater than RM 0.00, or leave it blank.`,
          );
          return;
        }
        parsedAmounts.set(item.localId, parsedSen);
      } catch {
        setErrorMessage(
          `Please enter a valid Ringgit amount for "${item.prepared.fileName}" (e.g. 250.00), or leave it blank.`,
        );
        return;
      }
    }

    // 2. Submit sequentially; preserve already-succeeded records if a later file fails
    setPhase('submitting');
    const newlySubmitted: PaymentSubmission[] = [];
    const succeededLocalIds = new Set<string>();

    for (const item of currentItems) {
      try {
        const payload: CreateSubmissionRequest = {
          cycleId: cycle.id,
          fileName: item.prepared.fileName,
          mimeType: item.prepared.mimeType,
          fileSizeBytes: item.prepared.sizeBytes,
          fileSha256: item.fileSha256,
          fileBase64: item.prepared.base64,
          declaredAmountSen: parsedAmounts.get(item.localId) ?? null,
          tenantNote: tenantNote.trim() || undefined,
          ocrResult: item.summary,
        };

        const response = tenantId
          ? await submitTenantReceiptById(tenantId, payload)
          : token
            ? await submitTenantReceipt(token, payload)
            : (() => {
                throw new Error('Missing housemate profile for receipt submission.');
              })();

        newlySubmitted.push(response.submission);
        succeededLocalIds.add(item.localId);
        onSubmitted?.(response.submission);
      } catch (err: unknown) {
        // Remove any receipts that already succeeded so retry never double-sends them
        if (succeededLocalIds.size > 0) {
          setSubmittedRecords((prev) => [...prev, ...newlySubmitted]);
          setItems((prev) => {
            for (const q of prev) {
              if (succeededLocalIds.has(q.localId) && q.previewImageUrl) {
                URL.revokeObjectURL(q.previewImageUrl);
              }
            }
            return prev.filter((q) => !succeededLocalIds.has(q.localId));
          });
        }
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Could not submit your receipt right now. Please try again.';
        setErrorMessage(
          succeededLocalIds.size > 0
            ? `${succeededLocalIds.size} receipt(s) sent, but "${item.prepared.fileName}" failed: ${msg}`
            : msg,
        );
        setPhase('preview');
        return;
      }
    }

    revokeUrls(currentItems);
    setItems([]);
    setSubmittedRecords((prev) => [...prev, ...newlySubmitted]);
    setPhase('submitted');
  }, [cycle.id, onSubmitted, revokeUrls, tenantId, tenantNote, token]);

  if (!open) return null;

  const canAddMore = items.length < MAX_BATCH_RECEIPTS && phase !== 'submitting';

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
        multiple
        accept="image/png,image/jpeg,image/webp,application/pdf"
        onChange={handleInputChange}
        className="sr-only"
      />

      {phase === 'submitted' && submittedRecords.length > 0 ? (
        <div className="space-y-5 py-3 text-center">
          <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-[#DCFCE7] text-[#14532D]">
            <CheckCircle2 className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-base font-semibold text-[#111111]">
              {submittedRecords.length === 1
                ? 'Sent. Waiting for admin confirmation'
                : `${submittedRecords.length} receipts sent. Waiting for admin confirmation`}
            </h3>
            <p className="mx-auto max-w-sm text-sm text-[#5F6368]">
              Your upload for <span className="font-medium text-[#111111]">{cycle.label}</span> has
              been received. Your balance updates once the house admin confirms each transfer.
            </p>
          </div>

          <ul className="divide-y divide-[#F1F2F3] rounded-lg border border-[#E8E8E8] bg-[#F9FAFB] text-left text-xs">
            {submittedRecords.map((rec) => {
              const shownSen = rec.declaredAmountSen ?? rec.ocrResult?.amountSen;
              return (
                <li key={rec.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[#111111]">
                      {rec.fileName || 'Payment receipt'}
                    </p>
                    {shownSen != null && (
                      <MoneyText
                        sen={shownSen}
                        className="mt-0.5 block font-semibold text-[#111111]"
                      />
                    )}
                  </div>
                  <StatusPill status={rec.status} compact />
                </li>
              );
            })}
          </ul>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[46px] w-full items-center justify-center rounded-md bg-[#111111] px-4 text-sm font-medium text-white hover:bg-[#27272A]"
          >
            Done
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {errorMessage ? (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-[#FECACA] bg-[#FEE2E2] px-3.5 py-3 text-xs text-[#991B1B]"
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
                className="flex min-h-[156px] w-full flex-col items-center justify-center gap-2.5 rounded-lg border border-dashed border-[#D1D5DB] bg-[#F9FAFB] px-4 py-6 text-center hover:border-[#111111] hover:bg-[#F4F5F6]"
              >
                <span className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-[#E8E8E8] bg-white text-[#111111]">
                  <Upload className="h-5 w-5" />
                </span>
                <div>
                  <p className="text-sm font-semibold text-[#111111]">
                    Choose Receipt(s) (PNG, JPG, or PDF)
                  </p>
                  <p className="mt-1 text-xs text-[#5F6368]">
                    Select one or multiple files (up to {MAX_BATCH_RECEIPTS}) if you paid in more
                    than one transfer.
                  </p>
                </div>
              </button>

              {settings.payeeName || settings.bankName ? (
                <p className="text-center text-xs text-[#5F6368]">
                  Expected recipient:{' '}
                  <span className="font-medium text-[#111111]">
                    {settings.payeeName || 'House Admin'}
                  </span>
                  {settings.bankName ? ` · ${settings.bankName}` : ''}
                </p>
              ) : null}
            </div>
          ) : null}

          {/* Inline scan progress */}
          {phase === 'scanning' ? (
            <div className="rounded-lg border border-[#E8E8E8] bg-[#F9FAFB] p-4">
              <div className="flex items-center gap-3">
                <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[#111111]" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-[#111111]">
                    {scanLabel || progress.message}
                  </p>
                  <p className="mt-0.5 text-xs text-[#5F6368]">{progress.message}</p>
                </div>
                <span className="text-xs font-semibold text-[#5F6368] tabular-nums">
                  {Math.max(5, Math.min(100, Math.round(progress.percent)))}%
                </span>
              </div>
              <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[#E5E7EB]">
                <div
                  className="h-full rounded-full bg-[#111111] transition-[width] duration-300"
                  style={{ width: `${Math.max(8, Math.min(100, progress.percent))}%` }}
                />
              </div>
            </div>
          ) : null}

          {/* Queued receipt cards (shown in preview, submitting, or while adding more files) */}
          {items.length > 0 ? (
            <div className="space-y-3">
              {items.map((item, idx) => {
                const { summary, prepared } = item;
                const amountBadgeInfo = getAmountBadgeInfo(summary);
                const hasWarnings =
                  summary.warnings.length > 0 ||
                  summary.transactionStatus === 'FAILED_OR_PENDING' ||
                  summary.duplicateCheck.isDuplicate;

                return (
                  <div
                    key={item.localId}
                    className="overflow-hidden rounded-lg border border-[#E8E8E8] bg-white"
                  >
                    {/* Card Header */}
                    <div className="flex items-center gap-3 border-b border-[#F1F2F3] bg-[#F9FAFB] px-3.5 py-2.5">
                      {item.previewImageUrl ? (
                        <img
                          src={item.previewImageUrl}
                          alt={`Selected receipt ${idx + 1}`}
                          className="h-10 w-10 shrink-0 rounded border border-[#E8E8E8] bg-white object-cover"
                        />
                      ) : (
                        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded border border-[#E8E8E8] bg-white text-[#5F6368]">
                          {prepared.mimeType === 'application/pdf' ? (
                            <FileText className="h-4 w-4" />
                          ) : (
                            <ImageIcon className="h-4 w-4" />
                          )}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-semibold text-[#111111]">
                          {items.length > 1 ? `Receipt ${idx + 1} · ` : ''}
                          {prepared.fileName}
                        </p>
                        <p className="text-[11px] text-[#5F6368]">
                          {formatBytesHuman(prepared.sizeBytes)}
                          {prepared.wasCompressed ? ' · Optimized' : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={phase === 'submitting' || phase === 'scanning'}
                        onClick={() => handleRemoveItem(item.localId)}
                        aria-label={`Remove ${prepared.fileName}`}
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[#5F6368] hover:bg-[#FEE2E2] hover:text-[#991B1B] disabled:opacity-40"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>

                    {/* Scan summary rows */}
                    <div className="divide-y divide-[#F1F2F3] text-xs">
                      <div className="flex items-start justify-between gap-3 px-3.5 py-2.5">
                        <div className="min-w-0">
                          <p className="text-[#5F6368]">Detected Amount</p>
                          <p className="mt-0.5 text-sm font-semibold text-[#111111] tabular-nums">
                            {summary.amountSen != null ? (
                              <MoneyText sen={summary.amountSen} />
                            ) : (
                              <span className="font-medium text-[#5F6368]">Not detected</span>
                            )}
                          </p>
                          {items.length === 1 && (
                            <p className="mt-0.5 text-[11px] text-[#5F6368]">
                              {amountBadgeInfo.detail}
                            </p>
                          )}
                        </div>
                        {items.length === 1 && (
                          <span
                            className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${amountBadgeInfo.tone}`}
                          >
                            {amountBadgeInfo.label}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-3 px-3.5 py-2">
                        <div className="min-w-0">
                          <span className="text-[#5F6368]">Recipient: </span>
                          <span className="font-medium text-[#111111]">
                            {summary.payeeNameExtracted || 'Not detected'}
                          </span>
                        </div>
                        <StatusPill status={summary.payeeMatchStatus} compact />
                      </div>

                      <div className="flex items-center justify-between gap-3 px-3.5 py-2">
                        <span className="text-[#5F6368]">
                          Bank:{' '}
                          <strong className="font-medium text-[#111111]">
                            {summary.detectedBank || 'Not detected'}
                          </strong>
                        </span>
                        {summary.referenceId && (
                          <span className="truncate font-mono text-[11px] text-[#5F6368]">
                            Ref {summary.referenceId}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Per-receipt warnings */}
                    {hasWarnings ? (
                      <div
                        className={`border-t px-3.5 py-2.5 text-[11px] ${
                          summary.transactionStatus === 'FAILED_OR_PENDING' ||
                          summary.duplicateCheck.isDuplicate
                            ? 'border-[#FECACA] bg-[#FEE2E2]/60 text-[#991B1B]'
                            : 'border-[#FDE68A] bg-[#FEF3C7]/60 text-[#92400E]'
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <ul className="space-y-0.5">
                            {summary.warnings.map((w, wIdx) => (
                              <li key={wIdx}>{w}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    ) : null}

                    {/* Per-receipt amount override */}
                    <div className="border-t border-[#F1F2F3] bg-[#F9FAFB] px-3.5 py-2.5">
                      <label
                        htmlFor={`declared-amt-${item.localId}`}
                        className="block text-[11px] font-medium text-[#5F6368]"
                      >
                        Amount transferred (RM){' '}
                        <span className="font-normal">
                          {summary.amountSen == null ? '— recommended' : '— optional'}
                        </span>
                      </label>
                      <input
                        id={`declared-amt-${item.localId}`}
                        type="text"
                        inputMode="decimal"
                        value={item.declaredAmountInput}
                        disabled={phase === 'submitting'}
                        onChange={(e) => handleUpdateAmount(item.localId, e.target.value)}
                        placeholder={
                          items.length === 1 ? senToRm(expectedDueSen).toFixed(2) : '0.00'
                        }
                        className="mt-1 min-h-[38px] w-full rounded-md border border-[#D1D5DB] bg-white px-3 text-sm text-[#111111] tabular-nums placeholder:text-[#9CA3AF] focus:border-[#1F6F5C] focus:outline-none"
                      />
                    </div>
                  </div>
                );
              })}

              {/* Combined total strip when 2+ receipts queued */}
              {items.length >= 2 && (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-[#E8E8E8] bg-[#F9FAFB] px-3.5 py-3 text-xs">
                  <div>
                    <p className="font-semibold text-[#111111]">
                      Combined Transfers ({items.length})
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#5F6368] tabular-money">
                      {combinedTotalSen === 0
                        ? `Remaining due ${formatRm(expectedDueSen)}`
                        : combinedDiffSen === 0
                          ? `Matches remaining due ${formatRm(expectedDueSen)}`
                          : combinedDiffSen < 0
                            ? `${formatRm(Math.abs(combinedDiffSen))} still left after confirmation`
                            : `+${formatRm(combinedDiffSen)} above remaining due`}
                    </p>
                  </div>
                  <MoneyText
                    sen={combinedTotalSen}
                    className={`text-base font-semibold ${
                      combinedTotalSen > 0 && combinedDiffSen >= 0
                        ? 'text-[#1F6F5C]'
                        : 'text-[#111111]'
                    }`}
                  />
                </div>
              )}

              {/* Add another receipt button */}
              {canAddMore && phase !== 'scanning' && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-[#D1D5DB] bg-white px-4 text-xs font-medium text-[#111111] hover:border-[#111111] hover:bg-[#F9FAFB]"
                >
                  <Plus className="h-4 w-4" />
                  <span>
                    Add another receipt ({items.length}/{MAX_BATCH_RECEIPTS})
                  </span>
                </button>
              )}

              {/* Shared optional note + Submit CTA (when not actively scanning) */}
              {phase !== 'scanning' && (
                <>
                  <div>
                    <label
                      htmlFor="tenant-receipt-note"
                      className="block text-xs font-medium text-[#111111]"
                    >
                      Note for admin <span className="font-normal text-[#5F6368]">— optional</span>
                    </label>
                    <textarea
                      id="tenant-receipt-note"
                      rows={2}
                      maxLength={280}
                      value={tenantNote}
                      disabled={phase === 'submitting'}
                      onChange={(e) => setTenantNote(e.target.value)}
                      placeholder="e.g. Paid in 2 transfers (RM 250 + RM 206.40)"
                      className="mt-1 w-full rounded-md border border-[#D1D5DB] bg-white px-3 py-2 text-sm text-[#111111] placeholder:text-[#9CA3AF] focus:border-[#1F6F5C] focus:outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleSubmit()}
                    disabled={phase === 'submitting'}
                    className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-md bg-[#111111] px-4 text-sm font-medium text-white hover:bg-[#27272A] disabled:opacity-60"
                  >
                    {phase === 'submitting' ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>
                          {items.length > 1
                            ? `Sending ${items.length} receipts…`
                            : 'Sending for review…'}
                        </span>
                      </>
                    ) : (
                      <span>
                        {items.length > 1
                          ? `Submit ${items.length} Receipts for Admin Review`
                          : 'Submit for Admin Review'}
                      </span>
                    )}
                  </button>
                </>
              )}
            </div>
          ) : null}
        </div>
      )}
    </ModalSheet>
  );
}
