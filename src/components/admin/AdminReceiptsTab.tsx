import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileCheck2,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import { computeDepositRedistribution, computeTenantStatement } from '../../../shared/calculator';
import { formatCompactRm, formatRm } from '../../../shared/money';
import type {
  BillItem,
  BillingCycle,
  DepositTransaction,
  HouseSettings,
  LedgerTransaction,
  OcrAmountMatchStatus,
  PaymentSubmission,
  RejectionReasonCode,
  Sen,
  Tenant,
} from '../../../shared/types';
import {
  confirmSubmission,
  deleteSubmissionFile,
  fetchProtectedFileBlobUrl,
  rejectSubmission,
  rescanSubmission,
  reverseSubmission,
} from '../../lib/api';
import { runClientReceiptOcr } from '../../ocr/clientOcr';
import { FilePreviewPane } from '../shared/FileViewerModal';
import { MoneyText } from '../shared/MoneyText';
import { StatusPill } from '../shared/StatusPill';
import {
  extractErrorMessage,
  formatDateTime,
  formatRejectionReasonLabel,
  parseRmInputToSen,
  REJECTION_REASONS,
  senToEditableRm,
} from './adminUtils';

export interface AdminReceiptsTabProps {
  activeCycle: BillingCycle | null;
  allCycles: BillingCycle[];
  settings: HouseSettings | null;
  tenants: Tenant[];
  billItems: BillItem[];
  ledgerTransactions: LedgerTransaction[];
  depositTransactions: DepositTransaction[];
  submissions: PaymentSubmission[];
  loadingSubmissions?: boolean;
  onRefreshSubmissions?: () => Promise<void>;
  initialTenantFilter?: string | null;
  onClearTenantFilter?: () => void;
  initialSubmissionId?: string | null;
  onClearSubmissionSelection?: () => void;
}

type QueueFilter = 'PENDING_REVIEW' | 'CONFIRMED' | 'REJECTED_REVERSED' | 'ALL';

export function AdminReceiptsTab({
  activeCycle,
  allCycles,
  settings,
  tenants,
  billItems,
  ledgerTransactions,
  depositTransactions,
  submissions,
  loadingSubmissions = false,
  onRefreshSubmissions,
  initialTenantFilter,
  onClearTenantFilter,
  initialSubmissionId,
  onClearSubmissionSelection,
}: AdminReceiptsTabProps) {
  const [filter, setFilter] = useState<QueueFilter>('PENDING_REVIEW');
  const [scopeThisMonthOnly, setScopeThisMonthOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(true);

  // Manual verification inputs for currently selected PENDING_REVIEW submission
  const [confirmedRmInput, setConfirmedRmInput] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [autoCreditDeposit, setAutoCreditDeposit] = useState(true);
  const [splitDepositToHolders, setSplitDepositToHolders] = useState(true);
  const [applyBillCreditToHolders, setApplyBillCreditToHolders] = useState(false);

  // Reject flow state
  const [rejectPanelOpen, setRejectPanelOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState<RejectionReasonCode>('WRONG_AMOUNT');
  const [rejectNote, setRejectNote] = useState('');

  // Reverse flow state
  const [reversePanelOpen, setReversePanelOpen] = useState(false);
  const [reverseNote, setReverseNote] = useState('');

  // Action busy / toast / error states
  const [actionLoading, setActionLoading] = useState<
    'confirm_full' | 'confirm_partial' | 'reject' | 'reverse' | 'prune' | 'rescan' | null
  >(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const autoScannedIdsRef = useRef<Set<string>>(new Set());

  const cyclesById = useMemo(() => {
    const map: Record<string, BillingCycle> = {};
    for (const c of allCycles) map[c.id] = c;
    return map;
  }, [allCycles]);

  const tenantsById = useMemo(() => {
    const map: Record<string, Tenant> = {};
    for (const t of tenants) map[t.id] = t;
    return map;
  }, [tenants]);

  const tenantNamesById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const t of tenants) map[t.id] = t.name;
    return map;
  }, [tenants]);

  // If jumped here from Overview for a specific tenant, ensure Pending filter is active
  useEffect(() => {
    if (initialTenantFilter) {
      setFilter('PENDING_REVIEW');
      setScopeThisMonthOnly(false);
    }
  }, [initialTenantFilter]);

  // If jumped here from a notification (?submission=<id>), locate and select it
  useEffect(() => {
    if (!initialSubmissionId) return;
    const target = submissions.find((s) => s.id === initialSubmissionId);
    if (!target) return;
    setScopeThisMonthOnly(false);
    setFilter(target.status === 'PENDING_REVIEW' ? 'PENDING_REVIEW' : 'ALL');
    setSelectedId(target.id);
    onClearSubmissionSelection?.();
  }, [initialSubmissionId, submissions, onClearSubmissionSelection]);

  const scopedSubmissions = useMemo(() => {
    return submissions.filter((s) => {
      if (scopeThisMonthOnly && activeCycle && s.cycleId !== activeCycle.id) return false;
      if (initialTenantFilter && s.tenantId !== initialTenantFilter) return false;
      return true;
    });
  }, [submissions, scopeThisMonthOnly, activeCycle, initialTenantFilter]);

  const counts = useMemo(() => {
    let pending = 0;
    let confirmed = 0;
    let rejectedReversed = 0;
    for (const s of scopedSubmissions) {
      if (s.status === 'PENDING_REVIEW') pending += 1;
      else if (s.status === 'CONFIRMED_FULL' || s.status === 'CONFIRMED_PARTIAL') confirmed += 1;
      else rejectedReversed += 1;
    }
    return { pending, confirmed, rejectedReversed, all: scopedSubmissions.length };
  }, [scopedSubmissions]);

  const filteredSubmissions = useMemo(() => {
    return scopedSubmissions.filter((s) => {
      if (filter === 'PENDING_REVIEW') return s.status === 'PENDING_REVIEW';
      if (filter === 'CONFIRMED') {
        return s.status === 'CONFIRMED_FULL' || s.status === 'CONFIRMED_PARTIAL';
      }
      if (filter === 'REJECTED_REVERSED') {
        return s.status === 'REJECTED' || s.status === 'REVERSED';
      }
      return true;
    });
  }, [scopedSubmissions, filter]);

  // Keep a valid selected submission
  useEffect(() => {
    if (filteredSubmissions.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !filteredSubmissions.some((s) => s.id === selectedId)) {
      setSelectedId(filteredSubmissions[0].id);
    }
  }, [filteredSubmissions, selectedId]);

  const selectedSubmission = useMemo(
    () => filteredSubmissions.find((s) => s.id === selectedId) ?? filteredSubmissions[0] ?? null,
    [filteredSubmissions, selectedId],
  );

  // Compute selected tenant's current live statement for that submission's cycle
  const selectedStatement = useMemo(() => {
    if (!selectedSubmission) return null;
    const tenant = tenantsById[selectedSubmission.tenantId];
    if (!tenant) return null;
    const cycle = cyclesById[selectedSubmission.cycleId];
    const isCarriedForward = ledgerTransactions.some(
      (tx) =>
        tx.cycleId === selectedSubmission.cycleId &&
        tx.tenantId === tenant.id &&
        tx.type === 'CARRYOVER_SETTLED',
    );
    return computeTenantStatement({
      cycleId: selectedSubmission.cycleId,
      tenant,
      billItems,
      ledgerTransactions,
      submissions,
      roundingMode: cycle?.roundingMode ?? settings?.defaultRoundingMode ?? 'smart',
      isCarriedForward,
      tenantNamesById,
    });
  }, [
    selectedSubmission,
    tenantsById,
    cyclesById,
    billItems,
    ledgerTransactions,
    submissions,
    settings?.defaultRoundingMode,
    tenantNamesById,
  ]);

  // Detect any uncredited move-in deposit line in this cycle for this tenant
  const uncreditedDepositLineSen = useMemo<Sen>(() => {
    if (!selectedSubmission || !selectedStatement) return 0;
    const depositLines = selectedStatement.lines.filter(
      (l) => l.creditsDeposit && l.amountSen > 0,
    );
    if (depositLines.length === 0) return 0;
    const totalDepositLineSen = depositLines.reduce((sum, l) => sum + l.amountSen, 0);

    // Sum net move-in deposit credited (MOVE_IN credits plus any submission-linked ADJUSTMENT reversals)
    const netCreditedSen = depositTransactions.reduce((sum, tx) => {
      if (
        tx.tenantId === selectedSubmission.tenantId &&
        tx.cycleId === selectedSubmission.cycleId &&
        (tx.type === 'MOVE_IN' || (tx.type === 'ADJUSTMENT' && Boolean(tx.submissionId)))
      ) {
        return sum + tx.amountSen;
      }
      return sum;
    }, 0);
    const remainingToCredit = totalDepositLineSen - netCreditedSen;
    return remainingToCredit > 0 ? remainingToCredit : 0;
  }, [selectedSubmission, selectedStatement, depositTransactions]);

  // Existing active deposit holders eligible to receive an equal split of a new tenant's deposit
  const eligibleDepositRecipients = useMemo(() => {
    if (!selectedSubmission) return [];
    return tenants
      .filter(
        (t) =>
          t.status === 'active' &&
          t.id !== selectedSubmission.tenantId &&
          t.depositBalanceSen > 0,
      )
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }, [tenants, selectedSubmission]);

  const depositSplitPreview = useMemo(() => {
    if (
      uncreditedDepositLineSen <= 0 ||
      !autoCreditDeposit ||
      !splitDepositToHolders ||
      eligibleDepositRecipients.length === 0
    ) {
      return null;
    }
    const ids = eligibleDepositRecipients.map((t) => t.id);
    const shares = computeDepositRedistribution(uncreditedDepositLineSen, ids);
    const payerTenant = selectedSubmission ? tenantsById[selectedSubmission.tenantId] : null;
    const payerBefore = payerTenant?.depositBalanceSen ?? 0;
    const payerAfter = payerBefore + uncreditedDepositLineSen;
    const rows = eligibleDepositRecipients.map((t) => {
      const shareSen = shares[t.id] ?? 0;
      return {
        tenant: t,
        beforeSen: t.depositBalanceSen,
        shareSen,
        afterSen: t.depositBalanceSen - shareSen,
      };
    });
    const poolSen =
      tenants
        .filter((t) => t.status === 'active' || t.depositBalanceSen !== 0)
        .reduce((sum, t) => sum + t.depositBalanceSen, 0);
    return {
      payerName: payerTenant?.name ?? selectedSubmission?.tenantName ?? 'New tenant',
      payerBefore,
      payerAfter,
      rows,
      firstShareSen: rows[0]?.shareSen ?? 0,
      poolSen,
    };
  }, [
    uncreditedDepositLineSen,
    autoCreditDeposit,
    splitDepositToHolders,
    eligibleDepositRecipients,
    selectedSubmission,
    tenantsById,
    tenants,
  ]);

  // Reset form inputs when switching selected submission (or when private OCR hydrates)
  const selectedOcrAmountSen = selectedSubmission?.ocrResult?.amountSen ?? null;
  useEffect(() => {
    if (!selectedSubmission) return;
    setActionError(null);
    setRejectPanelOpen(false);
    setReversePanelOpen(false);
    setReviewNote('');
    setRejectNote('');
    setReverseNote('');
    setAutoCreditDeposit(true);
    setSplitDepositToHolders(true);
    setApplyBillCreditToHolders(false);

    const remainingDue =
      selectedStatement?.balanceSen ?? selectedSubmission.ocrResult?.expectedDueSen ?? 0;
    const ocrSen = selectedSubmission.ocrResult?.amountSen;
    const prefillSen =
      ocrSen && ocrSen > 0
        ? ocrSen
        : selectedSubmission.declaredAmountSen && selectedSubmission.declaredAmountSen > 0
          ? selectedSubmission.declaredAmountSen
          : Math.max(0, remainingDue);

    setConfirmedRmInput(prefillSen > 0 ? senToEditableRm(prefillSen) : '');
  }, [selectedSubmission?.id, selectedOcrAmountSen]); // eslint-disable-line react-hooks/exhaustive-deps

  const parsedConfirmedSen = useMemo(
    () => parseRmInputToSen(confirmedRmInput, false),
    [confirmedRmInput],
  );

  const liveBalanceAfterConfirm = useMemo(() => {
    if (!selectedStatement || parsedConfirmedSen === null) return null;
    return selectedStatement.balanceSen - parsedConfirmedSen;
  }, [selectedStatement, parsedConfirmedSen]);

  const canConfirmFull =
    parsedConfirmedSen !== null &&
    parsedConfirmedSen > 0 &&
    (liveBalanceAfterConfirm === null || liveBalanceAfterConfirm <= 0);

  const canConfirmPartial =
    parsedConfirmedSen !== null &&
    parsedConfirmedSen > 0 &&
    (liveBalanceAfterConfirm === null || liveBalanceAfterConfirm > 0);

  const handleConfirm = async (mode: 'CONFIRMED_FULL' | 'CONFIRMED_PARTIAL') => {
    if (!selectedSubmission) return;
    setActionError(null);

    if (parsedConfirmedSen === null || parsedConfirmedSen <= 0) {
      setActionError('Enter the confirmed amount actually received in RM (greater than 0).');
      return;
    }

    if (mode === 'CONFIRMED_FULL' && liveBalanceAfterConfirm !== null && liveBalanceAfterConfirm > 0) {
      setActionError(
        `This amount still leaves ${formatRm(liveBalanceAfterConfirm)} unpaid. Use "Confirm Partial" or enter the full remaining due.`,
      );
      return;
    }

    if (mode === 'CONFIRMED_PARTIAL' && liveBalanceAfterConfirm !== null && liveBalanceAfterConfirm <= 0) {
      setActionError(
        'This amount settles the full balance due. Use "Confirm Full (RM 0)" instead.',
      );
      return;
    }

    setActionLoading(mode === 'CONFIRMED_FULL' ? 'confirm_full' : 'confirm_partial');
    try {
      const shouldRedistribute =
        uncreditedDepositLineSen > 0 &&
        autoCreditDeposit &&
        splitDepositToHolders &&
        eligibleDepositRecipients.length > 0;
      await confirmSubmission(selectedSubmission.id, {
        mode,
        confirmedAmountSen: parsedConfirmedSen,
        note: reviewNote.trim() || undefined,
        creditDepositSen:
          uncreditedDepositLineSen > 0 && autoCreditDeposit
            ? uncreditedDepositLineSen
            : undefined,
        redistributeDepositToTenantIds: shouldRedistribute
          ? eligibleDepositRecipients.map((t) => t.id)
          : undefined,
        applyBillCreditToRecipients:
          shouldRedistribute && applyBillCreditToHolders ? true : undefined,
      });
      await onRefreshSubmissions?.();
      setToast(
        `Confirmed ${formatRm(parsedConfirmedSen)} for ${selectedSubmission.tenantName}.`,
      );
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Failed to confirm receipt.'));
    } finally {
      setActionLoading(null);
    }
  };

  const handleReject = async () => {
    if (!selectedSubmission) return;
    setActionError(null);
    setActionLoading('reject');
    try {
      await rejectSubmission(selectedSubmission.id, {
        reasonCode: rejectReason,
        note: rejectNote.trim() || undefined,
      });
      await onRefreshSubmissions?.();
      setRejectPanelOpen(false);
      setToast(`Rejected receipt from ${selectedSubmission.tenantName}.`);
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Failed to reject receipt.'));
    } finally {
      setActionLoading(null);
    }
  };

  const handleReverse = async () => {
    if (!selectedSubmission) return;
    setActionError(null);
    setActionLoading('reverse');
    try {
      await reverseSubmission(selectedSubmission.id, {
        note: reverseNote.trim() || undefined,
      });
      await onRefreshSubmissions?.();
      setReversePanelOpen(false);
      setToast(`Reversed confirmed payment for ${selectedSubmission.tenantName}.`);
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Failed to reverse payment.'));
    } finally {
      setActionLoading(null);
    }
  };

  const handlePruneFile = async () => {
    if (!selectedSubmission || !selectedSubmission.receiptFileId) return;
    if (
      !window.confirm(
        'Delete the stored receipt image/PDF file to free space? The verification audit record and ledger amounts will remain intact.',
      )
    ) {
      return;
    }
    setActionError(null);
    setActionLoading('prune');
    try {
      await deleteSubmissionFile(selectedSubmission.id);
      await onRefreshSubmissions?.();
      setToast('Pruned stored receipt file while keeping the audit record.');
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Failed to remove stored file.'));
    } finally {
      setActionLoading(null);
    }
  };

  const handleRescan = async () => {
    if (!selectedSubmission || !selectedSubmission.receiptFileId) return;
    setActionError(null);
    setActionLoading('rescan');
    let objectUrl: string | null = null;
    try {
      const { url, mimeType } = await fetchProtectedFileBlobUrl(selectedSubmission.receiptFileId, {
        asAdmin: true,
      });
      objectUrl = url;
      const blob = await (await fetch(url)).blob();
      const file = new File(
        [blob],
        selectedSubmission.fileName || 'receipt.png',
        { type: mimeType || selectedSubmission.mimeType || blob.type || 'image/png' },
      );

      const expectedDueSen =
        selectedSubmission.ocrResult?.expectedDueSen ??
        selectedStatement?.balanceSen ??
        selectedSubmission.declaredAmountSen ??
        0;

      const ocrRun = await runClientReceiptOcr(
        file,
        {
          expectedPayeeName: settings?.payeeName?.trim() || '',
          payeeAliases: settings?.payeeAliases,
          expectedBankName: settings?.bankName,
          bankAccountLast4: settings?.bankAccountLast4,
          expectedDueSen,
          billingCycleId: selectedSubmission.cycleId,
        },
        {
          expectedDueSen,
          existingSubmissions: submissions.map((s) => ({
            id: s.id,
            status: s.status,
            fileSha256: s.fileSha256,
            referenceId: s.ocrResult?.referenceId ?? null,
            ocrResult: s.ocrResult
              ? {
                  referenceId: s.ocrResult.referenceId ?? null,
                  normalizedReferenceId: s.ocrResult.normalizedReferenceId ?? null,
                }
              : undefined,
            cycleId: s.cycleId,
            tenantName: s.tenantName,
            submittedAt: s.submittedAt,
          })),
          excludeSubmissionId: selectedSubmission.id,
        },
      );

      await rescanSubmission(selectedSubmission.id, ocrRun.summary);
      if (
        selectedSubmission.status === 'PENDING_REVIEW' &&
        !confirmedRmInput.trim() &&
        ocrRun.summary.amountSen &&
        ocrRun.summary.amountSen > 0
      ) {
        setConfirmedRmInput(senToEditableRm(ocrRun.summary.amountSen));
      }
      await onRefreshSubmissions?.();
      setToast('Receipt re-scanned.');
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Failed to re-scan receipt.'));
    } finally {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
      setActionLoading(null);
    }
  };

  // Automatically scan receipts uploaded via WhatsApp shortcut the first time they are opened
  useEffect(() => {
    if (
      !selectedSubmission ||
      !selectedSubmission.ocrPending ||
      !selectedSubmission.receiptFileId ||
      actionLoading !== null ||
      autoScannedIdsRef.current.has(selectedSubmission.id)
    ) {
      return;
    }
    autoScannedIdsRef.current.add(selectedSubmission.id);
    void handleRescan();
  }, [selectedSubmission?.id, selectedSubmission?.ocrPending, selectedSubmission?.receiptFileId, actionLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-4">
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

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'PENDING_REVIEW', label: 'Pending Review', count: counts.pending },
              { id: 'CONFIRMED', label: 'Confirmed', count: counts.confirmed },
              { id: 'REJECTED_REVERSED', label: 'Rejected / Reversed', count: counts.rejectedReversed },
              { id: 'ALL', label: 'All', count: counts.all },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium transition-colors ${
                  active
                    ? 'border-zinc-900 bg-zinc-900 text-white'
                    : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-900'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-money ${
                    active
                      ? 'bg-white/20 text-white'
                      : tab.id === 'PENDING_REVIEW' && tab.count > 0
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-zinc-100 text-zinc-600'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {initialTenantFilter && (
            <button
              type="button"
              onClick={onClearTenantFilter}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-zinc-300 bg-zinc-100 px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-200"
            >
              <span>Tenant: {tenantsById[initialTenantFilter]?.name ?? 'Filtered'}</span>
              <span aria-hidden="true">×</span>
            </button>
          )}

          {activeCycle && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-700">
              <input
                type="checkbox"
                checked={scopeThisMonthOnly}
                onChange={(e) => setScopeThisMonthOnly(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-900"
              />
              <span>{activeCycle.label} only</span>
            </label>
          )}
        </div>
      </div>

      {/* Empty Queue State */}
      {filteredSubmissions.length === 0 ? (
        <div className="rounded-xl border border-zinc-200 bg-white px-6 py-14 text-center">
          <FileCheck2 className="mx-auto h-8 w-8 text-zinc-300" />
          <p className="mt-3 text-sm font-semibold text-zinc-900">
            {filter === 'PENDING_REVIEW'
              ? 'No receipts waiting for review'
              : 'No receipts match this filter'}
          </p>
          <p className="mt-1 text-xs text-zinc-500">
            {filter === 'PENDING_REVIEW'
              ? 'When housemates upload a transfer screenshot or bank PDF, it will appear here for manual confirmation.'
              : 'Try switching filter tabs or showing all months.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Queue Selector Strip (when 2+ items) */}
          {filteredSubmissions.length > 1 && (
            <div className="flex gap-2 overflow-x-auto pb-1 ledger-scroll">
              {filteredSubmissions.map((sub) => {
                const isSelected = sub.id === selectedSubmission?.id;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => setSelectedId(sub.id)}
                    className={`flex min-w-[200px] shrink-0 flex-col gap-1 rounded-xl border p-3 text-left transition-colors ${
                      isSelected
                        ? 'border-zinc-900 bg-white ring-1 ring-zinc-900'
                        : 'border-zinc-200 bg-white hover:border-zinc-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-zinc-900">
                        {sub.tenantName}
                      </span>
                      <StatusPill status={sub.status} compact />
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500">
                      <span>{cyclesById[sub.cycleId]?.label ?? sub.cycleId}</span>
                      <span className="font-medium text-zinc-800 tabular-money">
                        {sub.confirmedAmountSen > 0
                          ? formatRm(sub.confirmedAmountSen)
                          : sub.ocrResult?.amountSen
                            ? `~${formatRm(sub.ocrResult.amountSen)}`
                            : sub.declaredAmountSen && sub.declaredAmountSen > 0
                              ? `~${formatRm(sub.declaredAmountSen)}`
                              : 'Check amount'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Split-Screen Verification Workspace */}
          {selectedSubmission && (() => {
            const ocr = selectedSubmission.ocrResult;
            const badge = selectedSubmission.ocrSummaryBadge;
            const hasFileLoading =
              !selectedSubmission.receiptFileId &&
              selectedSubmission.hasReceiptFile !== false &&
              loadingSubmissions;
            return (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* LEFT: Receipt Viewer Pane */}
              <div className="lg:col-span-7">
                <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
                  <div className="flex items-center justify-between gap-2 border-b border-zinc-100 px-4 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-zinc-900">
                        {selectedSubmission.fileName || 'Payment receipt'}
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        Uploaded {formatDateTime(selectedSubmission.submittedAt)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {selectedSubmission.receiptFileId &&
                        selectedSubmission.status !== 'PENDING_REVIEW' && (
                          <button
                            type="button"
                            onClick={handlePruneFile}
                            disabled={actionLoading === 'prune'}
                            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                            title="Delete old verified file to save storage"
                          >
                            {actionLoading === 'prune' ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Trash2 className="h-3 w-3" />
                            )}
                            <span>Prune file</span>
                          </button>
                        )}
                      <button
                        type="button"
                        onClick={() => setMobilePreviewOpen((v) => !v)}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-700 lg:hidden"
                      >
                        {mobilePreviewOpen ? (
                          <>
                            Hide <ChevronUp className="h-3.5 w-3.5" />
                          </>
                        ) : (
                          <>
                            Show <ChevronDown className="h-3.5 w-3.5" />
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  <div className={mobilePreviewOpen ? 'block' : 'hidden lg:block'}>
                    {selectedSubmission.receiptFileId ? (
                      <div className="p-3">
                        <FilePreviewPane
                          fileId={selectedSubmission.receiptFileId}
                          fileName={selectedSubmission.fileName}
                          mimeType={selectedSubmission.mimeType}
                          asAdmin
                        />
                      </div>
                    ) : hasFileLoading ? (
                      <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center text-xs text-zinc-500">
                        <Loader2 className="h-5 w-5 animate-spin text-zinc-400" />
                        <span>Loading receipt file...</span>
                      </div>
                    ) : (
                      <div className="px-6 py-16 text-center text-xs text-zinc-500">
                        Receipt file has been pruned to conserve space. Verification details and
                        ledger records are preserved.
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* RIGHT: OCR Assist Checklist + Manual Admin Action Controls */}
              <div className="lg:col-span-5 space-y-4">
                <div className="rounded-xl border border-zinc-200 bg-white p-4 space-y-4">
                  {/* Header */}
                  <div className="flex items-start justify-between gap-2 border-b border-zinc-100 pb-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-base font-semibold text-zinc-900">
                          {selectedSubmission.tenantName}
                        </h3>
                        <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600">
                          {cyclesById[selectedSubmission.cycleId]?.label ??
                            selectedSubmission.cycleId}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] font-medium text-zinc-500">
                        OCR Assist Checklist (Manual Confirmation Required)
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {selectedSubmission.receiptFileId && (
                        <button
                          type="button"
                          onClick={handleRescan}
                          disabled={actionLoading !== null}
                          className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60"
                          title="Re-scan the stored receipt file"
                        >
                          {actionLoading === 'rescan' ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3 w-3" />
                          )}
                          <span>{actionLoading === 'rescan' ? 'Scanning...' : 'Re-scan'}</span>
                        </button>
                      )}
                      <StatusPill status={selectedSubmission.status} compact />
                    </div>
                  </div>

                  {actionLoading === 'rescan' && (
                    <div className="flex items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600">
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-zinc-500" />
                      <span>
                        {selectedSubmission.ocrPending
                          ? 'Scanning receipt uploaded from WhatsApp...'
                          : 'Re-scanning receipt...'}
                      </span>
                    </div>
                  )}

                  {/* Duplicate Warning Banner */}
                  {(ocr?.duplicateCheck.isDuplicate || badge?.isDuplicate) && (
                    <div
                      role="alert"
                      className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
                    >
                      <div className="flex items-center gap-1.5 font-semibold">
                        <ShieldAlert className="h-4 w-4 shrink-0 text-rose-600" />
                        <span>Possible Duplicate Receipt Detected</span>
                      </div>
                      <p className="mt-1 text-[11px] text-rose-700">
                        {ocr?.duplicateCheck ? (
                          <>
                            Matched by{' '}
                            {ocr.duplicateCheck.matchType === 'BOTH'
                              ? 'identical file & reference ID'
                              : ocr.duplicateCheck.matchType === 'FILE_HASH'
                                ? 'identical file hash'
                                : 'same bank reference ID'}
                            {ocr.duplicateCheck.matchedTenantName &&
                              ` (previously uploaded by ${ocr.duplicateCheck.matchedTenantName}`}
                            {ocr.duplicateCheck.matchedCycleId &&
                              ` for ${ocr.duplicateCheck.matchedCycleId}`}
                            {ocr.duplicateCheck.matchedTenantName && ')'}
                            . Verify your bank statement before confirming.
                          </>
                        ) : (
                          'This receipt matched an earlier upload. Verify your bank statement before confirming.'
                        )}
                      </p>
                    </div>
                  )}

                  {/* Failed / Pending Bank Transaction Warning */}
                  {(ocr?.transactionStatus ?? badge?.transactionStatus) === 'FAILED_OR_PENDING' && (
                    <div
                      role="alert"
                      className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
                    >
                      <div className="flex items-center gap-1.5 font-semibold">
                        <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
                        <span>Receipt Indicates Failed or Pending Transfer</span>
                      </div>
                      <p className="mt-1 text-[11px] text-rose-700">
                        Detected status keywords:{' '}
                        {ocr?.statusKeywordsMatched?.join(', ') || 'Unsuccessful'}. Check your bank
                        balance carefully before confirming.
                      </p>
                    </div>
                  )}

                  {/* OCR Assist Checklist Rows */}
                  {!ocr && loadingSubmissions ? (
                    <div className="flex items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-4 text-xs text-zinc-500">
                      <Loader2 className="h-4 w-4 animate-spin text-zinc-400" />
                      <span>Loading scan details...</span>
                    </div>
                  ) : (
                    <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-zinc-50/50 text-xs">
                      {/* 1. Amount Check */}
                      <div className="flex items-start justify-between gap-2 px-3 py-2.5">
                        <div>
                          <p className="font-medium text-zinc-700">Amount Detected</p>
                          <p className="mt-0.5 text-[11px] text-zinc-500">
                            Remaining due:{' '}
                            <span className="font-medium text-zinc-800 tabular-money">
                              <MoneyText
                                sen={selectedStatement?.balanceSen ?? ocr?.expectedDueSen ?? 0}
                              />
                            </span>
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-semibold text-zinc-900 tabular-money">
                            {ocr && ocr.amountSen !== null ? (
                              <MoneyText sen={ocr.amountSen} />
                            ) : (
                              'Unreadable'
                            )}
                          </p>
                          <AmountMatchBadge
                            status={ocr?.amountMatchStatus ?? badge?.amountMatchStatus ?? 'UNREADABLE'}
                            remainingAfterSen={ocr?.remainingAfterPaymentSen ?? null}
                          />
                        </div>
                      </div>

                      {/* 2. Payee Check */}
                      <div className="flex items-start justify-between gap-2 px-3 py-2.5">
                        <div className="min-w-0">
                          <p className="font-medium text-zinc-700">Recipient / Payee</p>
                          <p className="mt-0.5 truncate text-[11px] text-zinc-500">
                            Expected: {settings?.payeeName || 'Configured Payee'}
                          </p>
                          {ocr?.payeeNameExtracted && (
                            <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-700">
                              Found: {ocr.payeeNameExtracted}
                            </p>
                          )}
                        </div>
                        <div className="shrink-0">
                          <StatusPill
                            status={ocr?.payeeMatchStatus ?? badge?.payeeMatchStatus ?? 'NOT_FOUND'}
                            compact
                          />
                        </div>
                      </div>

                      {/* 3. Bank Check */}
                      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                        <div>
                          <p className="font-medium text-zinc-700">Recipient Bank</p>
                          <p className="text-[11px] text-zinc-500">
                            Expected: {settings?.bankName || 'CIMB'}
                          </p>
                        </div>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                            ocr?.bankMatched === true
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : ocr?.bankMatched === false
                                ? 'border-amber-200 bg-amber-50 text-amber-700'
                                : 'border-zinc-200 bg-zinc-100 text-zinc-600'
                          }`}
                        >
                          {ocr?.detectedBank || 'Not detected'}
                        </span>
                      </div>

                      {/* 4. Transaction Status */}
                      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                        <span className="font-medium text-zinc-700">Transfer Status</span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                            (ocr?.transactionStatus ?? badge?.transactionStatus) === 'SUCCESS'
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : (ocr?.transactionStatus ?? badge?.transactionStatus) ===
                                  'FAILED_OR_PENDING'
                                ? 'border-rose-200 bg-rose-50 text-rose-700'
                                : 'border-zinc-200 bg-zinc-100 text-zinc-600'
                          }`}
                        >
                          {(ocr?.transactionStatus ?? badge?.transactionStatus) === 'SUCCESS'
                            ? 'Success'
                            : (ocr?.transactionStatus ?? badge?.transactionStatus) ===
                                'FAILED_OR_PENDING'
                              ? 'Failed / Pending'
                              : 'Not detected'}
                        </span>
                      </div>

                      {/* 5. Reference ID & Date */}
                      <div className="flex items-start justify-between gap-2 px-3 py-2.5">
                        <span className="font-medium text-zinc-700">Ref ID &amp; Date</span>
                        <div className="text-right">
                          <p className="font-mono text-[11px] text-zinc-800">
                            {ocr?.referenceId || '—'}
                          </p>
                          <p className="text-[11px] text-zinc-500">
                            {ocr?.transactionDateRaw ||
                              ocr?.transactionDateIso ||
                              'Date not detected'}
                          </p>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Additional OCR Warnings */}
                  {ocr && ocr.warnings.length > 0 && (
                    <ul className="space-y-1 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2.5 text-[11px] text-amber-800">
                      {ocr.warnings.map((w, i) => (
                        <li key={i} className="flex items-start gap-1.5">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{w}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {/* Tenant Note */}
                  {selectedSubmission.tenantNote && (
                    <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs">
                      <p className="text-[11px] font-medium text-zinc-500">Housemate note</p>
                      <p className="mt-0.5 text-zinc-800">{selectedSubmission.tenantNote}</p>
                    </div>
                  )}

                  {actionError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{actionError}</span>
                    </div>
                  )}

                  {/* ========================================================== */}
                  {/* MANUAL ADMIN CONTROLS: PENDING_REVIEW                      */}
                  {/* ========================================================== */}
                  {selectedSubmission.status === 'PENDING_REVIEW' && (
                    <div className="space-y-3 border-t border-zinc-100 pt-3">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor="confirm-amount-rm"
                            className="block text-xs font-semibold text-zinc-800"
                          >
                            Confirmed Amount Received (RM)
                          </label>
                          {selectedStatement &&
                            selectedStatement.balanceSen > 0 &&
                            parsedConfirmedSen !== selectedStatement.balanceSen && (
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmedRmInput(senToEditableRm(selectedStatement.balanceSen))
                                }
                                className="text-[11px] font-medium text-zinc-600 underline hover:text-zinc-900 tabular-money"
                              >
                                Fill full {formatRm(selectedStatement.balanceSen)}
                              </button>
                            )}
                        </div>
                        <div className="relative mt-1.5">
                          <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-zinc-400">
                            RM
                          </span>
                          <input
                            id="confirm-amount-rm"
                            type="text"
                            inputMode="decimal"
                            value={confirmedRmInput}
                            onChange={(e) => setConfirmedRmInput(e.target.value)}
                            placeholder="0.00"
                            className="min-h-[44px] w-full rounded-xl border border-zinc-300 bg-white pl-11 pr-3 text-base font-semibold text-zinc-900 tabular-money focus:border-zinc-900 focus:outline-none"
                          />
                        </div>

                        {/* Live After-Confirm Balance Preview */}
                        {liveBalanceAfterConfirm !== null && (
                          <p
                            className={`mt-1.5 text-xs font-medium tabular-money ${
                              liveBalanceAfterConfirm <= 0
                                ? 'text-emerald-700'
                                : 'text-amber-700'
                            }`}
                          >
                            {liveBalanceAfterConfirm === 0
                              ? 'After confirming: Remaining balance will be RM 0.00 (Paid in full)'
                              : liveBalanceAfterConfirm > 0
                                ? `After confirming: Remaining balance will be ${formatRm(liveBalanceAfterConfirm)} left`
                                : `After confirming: Overpayment credit of ${formatRm(Math.abs(liveBalanceAfterConfirm))}`}
                          </p>
                        )}
                      </div>

                      {/* Auto-Credit Deposit Counter + Equal Split Redistribution */}
                      {uncreditedDepositLineSen > 0 && (
                        <div className="space-y-2.5 rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] p-3 text-xs text-[#14532D]">
                          <label className="flex cursor-pointer items-start gap-2.5">
                            <input
                              type="checkbox"
                              checked={autoCreditDeposit}
                              onChange={(e) => setAutoCreditDeposit(e.target.checked)}
                              className="mt-0.5 h-4 w-4 rounded accent-[#1F6F5C]"
                            />
                            <span>
                              Credit{' '}
                              <strong className="tabular-money">
                                {formatRm(uncreditedDepositLineSen)}
                              </strong>{' '}
                              to {selectedSubmission.tenantName}&apos;s Deposit Counter
                            </span>
                          </label>

                          {autoCreditDeposit && eligibleDepositRecipients.length > 0 && (
                            <>
                              <label className="flex cursor-pointer items-start gap-2.5 border-t border-[#BBF7D0]/80 pt-2">
                                <input
                                  type="checkbox"
                                  checked={splitDepositToHolders}
                                  onChange={(e) => setSplitDepositToHolders(e.target.checked)}
                                  className="mt-0.5 h-4 w-4 rounded accent-[#1F6F5C]"
                                />
                                <span>
                                  Split{' '}
                                  <strong className="tabular-money">
                                    {formatCompactRm(uncreditedDepositLineSen)}
                                  </strong>{' '}
                                  equally among {eligibleDepositRecipients.length} existing holder
                                  {eligibleDepositRecipients.length === 1 ? '' : 's'} (
                                  <strong className="tabular-money">
                                    {formatCompactRm(
                                      Math.floor(
                                        uncreditedDepositLineSen /
                                          eligibleDepositRecipients.length,
                                      ),
                                    )}
                                  </strong>{' '}
                                  each)
                                </span>
                              </label>

                              {depositSplitPreview && (
                                <>
                                  <div className="space-y-1 rounded-md border border-[#BBF7D0] bg-white p-2.5 text-[11px] text-[#111111]">
                                    <div className="flex items-center justify-between gap-2 tabular-money">
                                      <span className="font-medium">
                                        {depositSplitPreview.payerName} (new)
                                      </span>
                                      <span>
                                        {formatRm(depositSplitPreview.payerBefore)} →{' '}
                                        <strong>{formatRm(depositSplitPreview.payerAfter)}</strong>
                                      </span>
                                    </div>
                                    {depositSplitPreview.rows.map((row) => (
                                      <div
                                        key={row.tenant.id}
                                        className="flex items-center justify-between gap-2 tabular-money"
                                      >
                                        <span className="truncate font-medium">
                                          {row.tenant.name}
                                        </span>
                                        <span className="shrink-0">
                                          {formatRm(row.beforeSen)} →{' '}
                                          <strong>{formatRm(row.afterSen)}</strong>{' '}
                                          <span className="font-semibold text-[#1F6F5C]">
                                            (Gets +{formatCompactRm(row.shareSen)})
                                          </span>
                                        </span>
                                      </div>
                                    ))}
                                    <div className="flex items-center justify-between border-t border-[#F1F2F3] pt-1 text-[#5F6368] tabular-money">
                                      <span>House deposit pool stays</span>
                                      <span className="font-medium text-[#111111]">
                                        {formatRm(depositSplitPreview.poolSen)}
                                      </span>
                                    </div>
                                  </div>

                                  <label className="flex cursor-pointer items-start gap-2 pt-0.5 text-[11px] text-[#14532D]">
                                    <input
                                      type="checkbox"
                                      checked={applyBillCreditToHolders}
                                      onChange={(e) =>
                                        setApplyBillCreditToHolders(e.target.checked)
                                      }
                                      className="mt-0.5 h-3.5 w-3.5 rounded accent-[#1F6F5C]"
                                    />
                                    <span>
                                      Also deduct{' '}
                                      <strong className="tabular-money">
                                        {formatCompactRm(depositSplitPreview.firstShareSen)}
                                      </strong>{' '}
                                      credit from their{' '}
                                      {cyclesById[selectedSubmission.cycleId]?.label ??
                                        selectedSubmission.cycleId}{' '}
                                      bill
                                    </span>
                                  </label>
                                </>
                              )}
                            </>
                          )}
                        </div>
                      )}

                      <div>
                        <label
                          htmlFor="review-note"
                          className="block text-xs font-medium text-zinc-600"
                        >
                          Admin Note (Optional)
                        </label>
                        <input
                          id="review-note"
                          type="text"
                          value={reviewNote}
                          onChange={(e) => setReviewNote(e.target.value)}
                          placeholder="e.g. Verified in CIMB statement"
                          className="mt-1 min-h-[38px] w-full rounded-xl border border-zinc-200 px-3 text-xs text-zinc-900 focus:border-zinc-900 focus:outline-none"
                        />
                      </div>

                      {/* 3 Crisp Action Buttons */}
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <button
                          type="button"
                          onClick={() => handleConfirm('CONFIRMED_FULL')}
                          disabled={actionLoading !== null || !canConfirmFull}
                          title={
                            !canConfirmFull && liveBalanceAfterConfirm !== null && liveBalanceAfterConfirm > 0
                              ? 'Enter the full remaining due to confirm in full, or use Confirm Partial'
                              : undefined
                          }
                          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-3 text-xs font-semibold text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {actionLoading === 'confirm_full' ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-4 w-4" />
                          )}
                          <span>Confirm Full (RM 0)</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleConfirm('CONFIRMED_PARTIAL')}
                          disabled={actionLoading !== null || !canConfirmPartial}
                          title={
                            !canConfirmPartial && liveBalanceAfterConfirm !== null && liveBalanceAfterConfirm <= 0
                              ? 'This amount settles the full balance — use Confirm Full (RM 0)'
                              : undefined
                          }
                          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {actionLoading === 'confirm_partial' ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Clock className="h-4 w-4" />
                          )}
                          <span>Confirm Partial</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => setRejectPanelOpen((v) => !v)}
                        disabled={actionLoading !== null}
                        className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                      >
                        <XCircle className="h-4 w-4" />
                        <span>{rejectPanelOpen ? 'Cancel Rejection' : 'Reject Receipt'}</span>
                      </button>

                      {/* 1-Tap Rejection Reason Panel */}
                      {rejectPanelOpen && (
                        <div className="space-y-3 rounded-xl border border-rose-200 bg-rose-50/50 p-3.5">
                          <p className="text-xs font-semibold text-rose-900">
                            Select rejection reason
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {REJECTION_REASONS.map((r) => (
                              <button
                                key={r.code}
                                type="button"
                                onClick={() => setRejectReason(r.code)}
                                className={`min-h-[34px] rounded-full border px-3 text-xs font-medium transition-colors ${
                                  rejectReason === r.code
                                    ? 'border-rose-700 bg-rose-700 text-white'
                                    : 'border-rose-200 bg-white text-rose-800 hover:bg-rose-100'
                                }`}
                              >
                                {r.label}
                              </button>
                            ))}
                          </div>
                          <input
                            type="text"
                            value={rejectNote}
                            onChange={(e) => setRejectNote(e.target.value)}
                            placeholder="Optional note shown to housemate..."
                            className="min-h-[38px] w-full rounded-xl border border-rose-200 bg-white px-3 text-xs text-zinc-900 focus:border-rose-600 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={handleReject}
                            disabled={actionLoading !== null}
                            className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl bg-rose-700 px-3 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
                          >
                            {actionLoading === 'reject' && (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            )}
                            <span>Confirm Rejection</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ========================================================== */}
                  {/* ALREADY CONFIRMED: Audit Summary + Undo / Reverse          */}
                  {/* ========================================================== */}
                  {(selectedSubmission.status === 'CONFIRMED_FULL' ||
                    selectedSubmission.status === 'CONFIRMED_PARTIAL') && (
                    <div className="space-y-3 border-t border-zinc-100 pt-3">
                      <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-emerald-800">Confirmed Amount</span>
                          <span className="text-sm font-bold text-emerald-800 tabular-money">
                            <MoneyText sen={selectedSubmission.confirmedAmountSen} />
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-emerald-700">
                          Reviewed {formatDateTime(selectedSubmission.reviewedAt)}
                          {selectedSubmission.reviewedBy && ` by ${selectedSubmission.reviewedBy}`}
                        </p>
                      </div>

                      {!reversePanelOpen ? (
                        <button
                          type="button"
                          onClick={() => setReversePanelOpen(true)}
                          className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>Undo / Reverse Confirmation</span>
                        </button>
                      ) : (
                        <div className="space-y-2.5 rounded-xl border border-rose-200 bg-rose-50/60 p-3">
                          <p className="text-xs font-semibold text-rose-900">
                            Reverse this payment?
                          </p>
                          <p className="text-[11px] text-rose-700">
                            This writes a compensating reversal entry and adds{' '}
                            <strong className="tabular-money">
                              {formatRm(selectedSubmission.confirmedAmountSen)}
                            </strong>{' '}
                            back to {selectedSubmission.tenantName}&apos;s balance.
                          </p>
                          <input
                            type="text"
                            value={reverseNote}
                            onChange={(e) => setReverseNote(e.target.value)}
                            placeholder="Reason for reversal (optional)"
                            className="min-h-[38px] w-full rounded-xl border border-rose-200 bg-white px-3 text-xs text-zinc-900 focus:border-rose-600 focus:outline-none"
                          />
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => setReversePanelOpen(false)}
                              className="min-h-[38px] flex-1 rounded-xl border border-zinc-200 bg-white text-xs font-medium text-zinc-700"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={handleReverse}
                              disabled={actionLoading === 'reverse'}
                              className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-rose-700 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
                            >
                              {actionLoading === 'reverse' && (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              )}
                              <span>Confirm Reverse</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ========================================================== */}
                  {/* REJECTED OR REVERSED AUDIT DETAILS                         */}
                  {/* ========================================================== */}
                  {(selectedSubmission.status === 'REJECTED' ||
                    selectedSubmission.status === 'REVERSED') && (
                    <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-xs space-y-1">
                      <p className="font-semibold text-zinc-800">
                        {selectedSubmission.status === 'REJECTED'
                          ? `Rejected: ${formatRejectionReasonLabel(selectedSubmission.rejectionReasonCode)}`
                          : 'Confirmation Reversed'}
                      </p>
                      {selectedSubmission.rejectionNote && (
                        <p className="text-zinc-600">{selectedSubmission.rejectionNote}</p>
                      )}
                      <p className="text-[11px] text-zinc-400">
                        Updated {formatDateTime(selectedSubmission.reviewedAt || selectedSubmission.updatedAt)}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}

function AmountMatchBadge({
  status,
  remainingAfterSen,
}: {
  status: OcrAmountMatchStatus;
  remainingAfterSen: Sen | null;
}) {
  if (status === 'EXACT_MATCH') {
    return (
      <span className="mt-0.5 inline-block rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
        Exact Match
      </span>
    );
  }
  if (status === 'PARTIAL') {
    return (
      <span className="mt-0.5 inline-block rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800 tabular-money">
        Partial
        {remainingAfterSen !== null && remainingAfterSen > 0
          ? ` · ${formatRm(remainingAfterSen)} left`
          : ''}
      </span>
    );
  }
  if (status === 'OVERPAY') {
    return (
      <span className="mt-0.5 inline-block rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700 tabular-money">
        Overpay
        {remainingAfterSen !== null && remainingAfterSen < 0
          ? ` · +${formatRm(Math.abs(remainingAfterSen))}`
          : ''}
      </span>
    );
  }
  return (
    <span className="mt-0.5 inline-block rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-medium text-rose-700">
      Unreadable
    </span>
  );
}
