import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Banknote,
  CalendarPlus,
  CheckCircle2,
  ChevronDown,
  Clock,
  Loader2,
  Lock,
  LockOpen,
  Plus,
  Trash2,
} from 'lucide-react';
import { computeDepositRedistribution } from '../../../shared/calculator';
import { formatCompactRm, formatRm } from '../../../shared/money';
import type {
  BillItem,
  BillingCycle,
  CycleId,
  CycleOverview,
  DepositTransaction,
  PaymentSubmission,
  Tenant,
  TenantStatement,
} from '../../../shared/types';
import { deleteCycle, recordManualPayment, updateCycle } from '../../lib/api';
import { ModalSheet } from '../shared/ModalSheet';
import { MoneyText } from '../shared/MoneyText';
import { StatusPill } from '../shared/StatusPill';
import {
  extractErrorMessage,
  formatShortDate,
  parseRmInputToSen,
  senToEditableRm,
} from './adminUtils';

export interface AdminOverviewTabProps {
  activeCycle: BillingCycle | null;
  allCycles?: BillingCycle[];
  overview: CycleOverview | null;
  tenants: Tenant[];
  billItems?: BillItem[];
  depositTransactions?: DepositTransaction[];
  submissions: PaymentSubmission[];
  onJumpToReceipts: (tenantId?: string) => void;
  onJumpToMiscAdjust: (tenantId: string) => void;
  onOpenNewMonth: () => void;
  onCycleDeleted?: (deletedCycleId: CycleId) => void;
}

export function AdminOverviewTab({
  activeCycle,
  allCycles = [],
  overview,
  tenants,
  billItems = [],
  depositTransactions = [],
  submissions,
  onJumpToReceipts,
  onJumpToMiscAdjust,
  onOpenNewMonth,
  onCycleDeleted,
}: AdminOverviewTabProps) {
  const [manualPayStmt, setManualPayStmt] = useState<TenantStatement | null>(null);
  const [manualAmountRm, setManualAmountRm] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [manualCreditDeposit, setManualCreditDeposit] = useState(true);
  const [manualSplitDeposit, setManualSplitDeposit] = useState(true);
  const [manualBillCredit, setManualBillCredit] = useState(false);
  const [savingManual, setSavingManual] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  const [expandedRowIds, setExpandedRowIds] = useState<Record<string, boolean>>({});

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [removeCarryOvers, setRemoveCarryOvers] = useState(false);
  const [deletingCycle, setDeletingCycle] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [togglingCycleStatus, setTogglingCycleStatus] = useState(false);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  const toggleRowExpand = (tenantId: string) => {
    setExpandedRowIds((prev) => ({ ...prev, [tenantId]: !prev[tenantId] }));
  };

  const tenantsById = useMemo(() => {
    const map: Record<string, Tenant> = {};
    for (const t of tenants) map[t.id] = t;
    return map;
  }, [tenants]);

  const totalPendingGlobal = useMemo(
    () => submissions.filter((s) => s.status === 'PENDING_REVIEW').length,
    [submissions],
  );

  const collectionPct = useMemo(() => {
    if (!overview || overview.collectibleExpectedSen <= 0) return 0;
    return Math.min(
      100,
      Math.max(0, Math.round((overview.collectiblePaidSen / overview.collectibleExpectedSen) * 100)),
    );
  }, [overview]);

  // Uncredited move-in deposit line for the manual payment modal tenant
  const manualUncreditedDepositSen = useMemo(() => {
    if (!manualPayStmt || !activeCycle) return 0;
    const depositLines = manualPayStmt.lines.filter((l) => l.creditsDeposit && l.amountSen > 0);
    if (depositLines.length === 0) return 0;
    const totalLineSen = depositLines.reduce((sum, l) => sum + l.amountSen, 0);
    const netCredited = depositTransactions.reduce((sum, tx) => {
      if (
        tx.tenantId === manualPayStmt.tenantId &&
        tx.cycleId === activeCycle.id &&
        (tx.type === 'MOVE_IN' || (tx.type === 'ADJUSTMENT' && Boolean(tx.submissionId)))
      ) {
        return sum + tx.amountSen;
      }
      return sum;
    }, 0);
    return Math.max(0, totalLineSen - netCredited);
  }, [manualPayStmt, activeCycle, depositTransactions]);

  const manualEligibleRecipients = useMemo(() => {
    if (!manualPayStmt) return [];
    return tenants
      .filter(
        (t) =>
          t.status === 'active' &&
          t.id !== manualPayStmt.tenantId &&
          t.depositBalanceSen > 0,
      )
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }, [tenants, manualPayStmt]);

  const manualSplitPreview = useMemo(() => {
    if (
      manualUncreditedDepositSen <= 0 ||
      !manualCreditDeposit ||
      !manualSplitDeposit ||
      manualEligibleRecipients.length === 0 ||
      !manualPayStmt
    ) {
      return null;
    }
    const shares = computeDepositRedistribution(
      manualUncreditedDepositSen,
      manualEligibleRecipients.map((t) => t.id),
    );
    const payer = tenantsById[manualPayStmt.tenantId];
    return {
      payerName: payer?.name ?? manualPayStmt.tenantName,
      payerBefore: payer?.depositBalanceSen ?? 0,
      payerAfter: (payer?.depositBalanceSen ?? 0) + manualUncreditedDepositSen,
      rows: manualEligibleRecipients.map((t) => ({
        tenant: t,
        beforeSen: t.depositBalanceSen,
        shareSen: shares[t.id] ?? 0,
        afterSen: t.depositBalanceSen - (shares[t.id] ?? 0),
      })),
      firstShareSen: shares[manualEligibleRecipients[0].id] ?? 0,
    };
  }, [
    manualUncreditedDepositSen,
    manualCreditDeposit,
    manualSplitDeposit,
    manualEligibleRecipients,
    manualPayStmt,
    tenantsById,
  ]);

  const carryOversFromActiveCount = useMemo(() => {
    if (!activeCycle) return 0;
    return billItems.filter(
      (b) => b.isCarryOver && b.sourceCycleId === activeCycle.id && b.cycleId !== activeCycle.id,
    ).length;
  }, [billItems, activeCycle]);

  const openManualModal = (stmt: TenantStatement) => {
    setManualPayStmt(stmt);
    setManualAmountRm(stmt.balanceSen > 0 ? senToEditableRm(stmt.balanceSen) : '');
    setManualNote('Cash / direct transfer');
    setManualCreditDeposit(true);
    setManualSplitDeposit(true);
    setManualBillCredit(false);
    setManualError(null);
  };

  const handleSaveManualPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualPayStmt || !activeCycle) return;
    setManualError(null);

    const amountSen = parseRmInputToSen(manualAmountRm, false);
    if (amountSen === null || amountSen <= 0) {
      setManualError('Enter a valid payment amount greater than RM 0.00.');
      return;
    }

    const shouldCredit = manualUncreditedDepositSen > 0 && manualCreditDeposit;
    const shouldSplit =
      shouldCredit && manualSplitDeposit && manualEligibleRecipients.length > 0;

    setSavingManual(true);
    try {
      await recordManualPayment({
        cycleId: activeCycle.id,
        tenantId: manualPayStmt.tenantId,
        amountSen,
        note: manualNote.trim() || undefined,
        creditDepositSen: shouldCredit ? manualUncreditedDepositSen : undefined,
        redistributeDepositToTenantIds: shouldSplit
          ? manualEligibleRecipients.map((t) => t.id)
          : undefined,
        applyBillCreditToRecipients: shouldSplit && manualBillCredit ? true : undefined,
      });
      setManualPayStmt(null);
      setBannerMessage(`Recorded manual payment for ${manualPayStmt.tenantName}.`);
    } catch (err) {
      setManualError(extractErrorMessage(err, 'Failed to record manual payment.'));
    } finally {
      setSavingManual(false);
    }
  };

  const handleDeleteCycle = async () => {
    if (!activeCycle) return;
    setDeleteError(null);
    setDeletingCycle(true);
    try {
      const deletedId = activeCycle.id;
      const deletedLabel = activeCycle.label;
      await deleteCycle(deletedId, { removeCarryOvers });
      setDeleteModalOpen(false);
      setRemoveCarryOvers(false);
      setBannerMessage(`Deleted ${deletedLabel}.`);
      onCycleDeleted?.(deletedId);
    } catch (err) {
      setDeleteError(extractErrorMessage(err, 'Failed to delete billing month.'));
    } finally {
      setDeletingCycle(false);
    }
  };

  const handleToggleCycleStatus = async () => {
    if (!activeCycle) return;
    setTogglingCycleStatus(true);
    setBannerMessage(null);
    try {
      const nextStatus = activeCycle.status === 'open' ? 'closed' : 'open';
      await updateCycle(activeCycle.id, { status: nextStatus });
      setBannerMessage(
        nextStatus === 'closed'
          ? `${activeCycle.label} marked as closed.`
          : `${activeCycle.label} reopened.`,
      );
    } catch (err) {
      setBannerMessage(extractErrorMessage(err, 'Could not update billing month status.'));
    } finally {
      setTogglingCycleStatus(false);
    }
  };

  if (!activeCycle || !overview) {
    return (
      <div className="rounded-xl border border-zinc-200 bg-white px-6 py-12 text-center">
        <p className="text-sm font-semibold text-zinc-900">No billing month created yet</p>
        <p className="mt-1 text-xs text-zinc-500">
          Create your first billing month to track rent, shared bills, and receipt verification.
        </p>
        <button
          type="button"
          onClick={onOpenNewMonth}
          className="mt-4 inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-800"
        >
          <CalendarPlus className="h-4 w-4" />
          New Month
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {bannerMessage && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{bannerMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerMessage(null)}
            className="text-emerald-700 hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 3 Flat Hairline KPI Cards */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {/* KPI 1: Collected / Expected */}
        <div className="rounded-xl border border-zinc-200 bg-white p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-zinc-500">Collected / Expected</p>
            <span className="text-xs font-semibold text-emerald-700 tabular-money">
              {collectionPct}%
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-xl font-semibold tracking-tight text-zinc-900 tabular-money">
              <MoneyText sen={overview.collectiblePaidSen} />
            </span>
            <span className="text-xs text-zinc-400 tabular-money">
              / <MoneyText sen={overview.collectibleExpectedSen} />
            </span>
          </div>
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
            <div
              className="h-full rounded-full bg-[#1F6F5C] transition-[width] duration-300"
              style={{ width: `${collectionPct}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] text-zinc-500">
            {overview.paidTenantCount} of {overview.totalBillableTenantCount} housemates settled
          </p>
        </div>

        {/* KPI 2: Outstanding */}
        <div className="rounded-xl border border-zinc-200 bg-white p-4">
          <p className="text-xs font-medium text-zinc-500">Outstanding</p>
          <p
            className={`mt-1.5 text-xl font-semibold tracking-tight tabular-money ${
              overview.totalOutstandingSen > 0 ? 'text-zinc-900' : 'text-emerald-700'
            }`}
          >
            <MoneyText sen={overview.totalOutstandingSen} />
          </p>
          <p className="mt-3 text-[11px] text-zinc-500">
            {overview.totalOverpaymentCreditsSen > 0 ? (
              <>
                Overpayment credits:{' '}
                <span className="font-medium text-emerald-700 tabular-money">
                  <MoneyText sen={overview.totalOverpaymentCreditsSen} />
                </span>
              </>
            ) : (
              'Excludes Admin self-settled share'
            )}
          </p>
        </div>

        {/* KPI 3: Pending Receipts (clickable -> jumps to Receipts tab) */}
        <button
          type="button"
          onClick={() => onJumpToReceipts()}
          className={`group rounded-xl border p-4 text-left transition-colors ${
            overview.pendingReviewCount > 0 || totalPendingGlobal > 0
              ? 'border-amber-200 bg-amber-50/40 hover:bg-amber-50/80'
              : 'border-zinc-200 bg-white hover:border-zinc-300 hover:bg-zinc-50/60'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-zinc-600">Pending Receipts</p>
            <ArrowUpRight className="h-4 w-4 text-zinc-400 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-zinc-700" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span
              className={`text-xl font-semibold tracking-tight tabular-money ${
                overview.pendingReviewCount > 0 ? 'text-amber-700' : 'text-zinc-900'
              }`}
            >
              {overview.pendingReviewCount}
            </span>
            {overview.pendingReviewAmountSen > 0 && (
              <span className="text-xs font-medium text-amber-700 tabular-money">
                (<MoneyText sen={overview.pendingReviewAmountSen} />)
              </span>
            )}
          </div>
          <p className="mt-3 text-[11px] text-zinc-500">
            {overview.pendingReviewCount > 0
              ? 'Click to review and confirm manually'
              : totalPendingGlobal > 0
                ? `${totalPendingGlobal} pending in other month(s)`
                : 'All submitted receipts reviewed'}
          </p>
        </button>
      </section>

      {/* Cycle Meta Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-zinc-600">
          <span className="inline-flex items-center gap-1.5">
            <StatusPill status={activeCycle.status === 'open' ? 'OPEN' : 'CLOSED'} compact />
          </span>
          <span>Due {formatShortDate(activeCycle.dueDate)}</span>
          <span>
            House bills total:{' '}
            <strong className="font-semibold text-zinc-900 tabular-money">
              <MoneyText sen={overview.houseTotalExpensesSen} />
            </strong>
          </span>
          <span className="text-zinc-400">
            Rounding:{' '}
            {activeCycle.roundingMode === 'smart'
              ? 'Smart'
              : activeCycle.roundingMode === 'exact'
                ? 'Exact sen'
                : 'Round up 10 sen'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleToggleCycleStatus}
            disabled={togglingCycleStatus}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md border border-[#E8E8E8] bg-white px-2.5 py-1 text-xs font-medium text-[#111111] hover:bg-[#F4F5F6] disabled:opacity-50"
          >
            {togglingCycleStatus ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : activeCycle.status === 'open' ? (
              <Lock className="h-3.5 w-3.5" />
            ) : (
              <LockOpen className="h-3.5 w-3.5" />
            )}
            <span>{activeCycle.status === 'open' ? 'Close Month' : 'Reopen Month'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setDeleteError(null);
              setRemoveCarryOvers(false);
              setDeleteModalOpen(true);
            }}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md border border-[#FECACA] bg-white px-2.5 py-1 text-xs font-medium text-[#991B1B] hover:bg-[#FEE2E2]/60"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Delete Month</span>
          </button>
        </div>
      </div>

      {/* Tenant Ledger */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-900">
            Tenant Ledger — {activeCycle.label}
          </h2>
          <span className="text-xs text-zinc-500">
            {overview.statements.length} housemate{overview.statements.length === 1 ? '' : 's'}
          </span>
        </div>

        {overview.statements.length === 0 ? (
          <div className="rounded-xl border border-zinc-200 bg-white px-6 py-10 text-center">
            <p className="text-sm font-medium text-zinc-900">No tenants in this cycle</p>
            <p className="mt-1 text-xs text-zinc-500">
              Add housemates in the Tenants tab to generate monthly statements.
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Clean Ledger Table — Totals First, Details on Click */}
            <div className="hidden overflow-hidden rounded-lg border border-[#E8E8E8] bg-white lg:block">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#E8E8E8] text-xs font-normal text-[#5F6368]">
                      <th className="px-4 py-2.5">Housemate</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5 text-right">Total</th>
                      <th className="px-4 py-2.5 text-right">Paid</th>
                      <th className="px-4 py-2.5 text-right">Leftover</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F1F2F3]">
                    {overview.statements.map((stmt) => {
                      const roomLabel = tenantsById[stmt.tenantId]?.roomLabel;
                      const isExpanded = Boolean(expandedRowIds[stmt.tenantId]);
                      return (
                        <tr key={stmt.tenantId} className="align-middle hover:bg-[#F9FAFB]/60">
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-[#111111]">{stmt.tenantName}</span>
                              {stmt.isHouseLead && (
                                <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[11px] font-medium text-[#374151]">
                                  Admin
                                </span>
                              )}
                              {roomLabel && (
                                <span className="text-xs text-[#5F6368]">{roomLabel}</span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => toggleRowExpand(stmt.tenantId)}
                              aria-expanded={isExpanded}
                              className="mt-1 inline-flex items-center gap-1 text-xs text-[#5F6368] hover:text-[#111111]"
                            >
                              <span>{isExpanded ? 'Hide breakdown' : `Details (${stmt.lines.length})`}</span>
                              <ChevronDown
                                className={`h-3 w-3 transition-transform duration-150 ${isExpanded ? 'rotate-180' : ''}`}
                              />
                            </button>
                            {isExpanded && stmt.lines.length > 0 && (
                              <ul className="mt-2 space-y-1 rounded-md border border-[#E8E8E8] bg-[#F9FAFB] p-2.5 text-xs">
                                {stmt.lines.map((line) => (
                                  <li
                                    key={`${line.billItemId}-${line.kind}`}
                                    className="flex items-center justify-between gap-4"
                                  >
                                    <span className="text-[#5F6368]">{line.label}</span>
                                    <span
                                      className={`font-medium tabular-money ${
                                        line.amountSen < 0 ? 'text-[#1F6F5C]' : 'text-[#111111]'
                                      }`}
                                    >
                                      <MoneyText sen={line.amountSen} signed={line.amountSen < 0} />
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </td>

                          <td className="px-4 py-3">
                            <StatusPill status={stmt.status} compact />
                            {stmt.pendingSubmissionCount > 0 && (
                              <p className="mt-1 flex items-center gap-1 text-[11px] text-[#92400E]">
                                <Clock className="h-3 w-3" />
                                {stmt.pendingSubmissionCount} pending
                              </p>
                            )}
                          </td>

                          <td className="px-4 py-3 text-right font-medium text-[#111111] tabular-money">
                            <MoneyText sen={stmt.totalDueSen} />
                          </td>

                          <td className="px-4 py-3 text-right text-[#1F6F5C] tabular-money">
                            {stmt.isHouseLead ? (
                              <span className="text-[#9CA3AF]">—</span>
                            ) : (
                              <MoneyText sen={stmt.confirmedPaidSen} />
                            )}
                          </td>

                          <td className="px-4 py-3 text-right font-semibold tabular-money">
                            {stmt.isHouseLead ? (
                              <span className="text-[#9CA3AF]">—</span>
                            ) : stmt.balanceSen < 0 ? (
                              <span className="text-[#1F6F5C]">
                                <MoneyText sen={stmt.balanceSen} signed />
                              </span>
                            ) : (
                              <span
                                className={
                                  stmt.balanceSen > 0 ? 'text-[#111111]' : 'text-[#1F6F5C]'
                                }
                              >
                                <MoneyText sen={stmt.balanceSen} />
                              </span>
                            )}
                          </td>

                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {stmt.pendingSubmissionCount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => onJumpToReceipts(stmt.tenantId)}
                                  className="inline-flex h-8 items-center gap-1 rounded-md border border-[#FDE68A] bg-[#FEF3C7] px-2.5 text-xs font-medium text-[#92400E] hover:bg-[#FDE68A]/70"
                                >
                                  Review
                                </button>
                              )}
                              {!stmt.isHouseLead && (
                                <button
                                  type="button"
                                  onClick={() => openManualModal(stmt)}
                                  className="inline-flex h-8 items-center gap-1 rounded-md border border-[#E8E8E8] bg-white px-2.5 text-xs font-medium text-[#111111] hover:bg-[#F4F5F6]"
                                >
                                  <Banknote className="h-3.5 w-3.5" />
                                  Cash
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onJumpToMiscAdjust(stmt.tenantId)}
                                className="inline-flex h-8 items-center gap-1 rounded-md border border-[#E8E8E8] bg-white px-2 text-xs font-medium text-[#5F6368] hover:bg-[#F4F5F6] hover:text-[#111111]"
                                title="Add individual charge or credit"
                              >
                                <Plus className="h-3.5 w-3.5" />
                                Misc
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Mobile / Tablet Ledger Cards */}
            <div className="space-y-3 lg:hidden">
              {overview.statements.map((stmt) => {
                const roomLabel = tenantsById[stmt.tenantId]?.roomLabel;
                const isExpanded = Boolean(expandedRowIds[stmt.tenantId]);
                return (
                  <article
                    key={stmt.tenantId}
                    className="rounded-lg border border-[#E8E8E8] bg-white p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-[#111111]">
                            {stmt.tenantName}
                          </h3>
                          {roomLabel && (
                            <span className="text-xs text-[#5F6368]">{roomLabel}</span>
                          )}
                          {stmt.isHouseLead && (
                            <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[11px] font-medium text-[#374151]">
                              Admin
                            </span>
                          )}
                        </div>
                      </div>
                      <StatusPill status={stmt.status} compact />
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                      <div>
                        <p className="text-[#5F6368]">Total</p>
                        <p className="font-semibold text-[#111111] tabular-money">
                          <MoneyText sen={stmt.totalDueSen} />
                        </p>
                      </div>
                      <div>
                        <p className="text-[#5F6368]">Paid</p>
                        <p className="font-medium text-[#1F6F5C] tabular-money">
                          {stmt.isHouseLead ? '—' : <MoneyText sen={stmt.confirmedPaidSen} />}
                        </p>
                      </div>
                      <div>
                        <p className="text-[#5F6368]">Leftover</p>
                        <p
                          className={`font-semibold tabular-money ${
                            stmt.isHouseLead
                              ? 'text-[#9CA3AF]'
                              : stmt.balanceSen > 0
                                ? 'text-[#111111]'
                                : 'text-[#1F6F5C]'
                          }`}
                        >
                          {stmt.isHouseLead ? (
                            '—'
                          ) : (
                            <MoneyText sen={stmt.balanceSen} signed={stmt.balanceSen < 0} />
                          )}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => toggleRowExpand(stmt.tenantId)}
                      aria-expanded={isExpanded}
                      className="mt-2.5 inline-flex items-center gap-1 text-xs font-medium text-[#5F6368] hover:text-[#111111]"
                    >
                      <span>{isExpanded ? 'Hide breakdown' : `Details (${stmt.lines.length})`}</span>
                      <ChevronDown
                        className={`h-3.5 w-3.5 transition-transform duration-150 ${isExpanded ? 'rotate-180' : ''}`}
                      />
                    </button>

                    {isExpanded && stmt.lines.length > 0 && (
                      <ul className="mt-2 space-y-1 rounded-md border border-[#E8E8E8] bg-[#F9FAFB] p-2.5 text-xs">
                        {stmt.lines.map((line) => (
                          <li
                            key={`${line.billItemId}-${line.kind}`}
                            className="flex items-center justify-between gap-3"
                          >
                            <span className="text-[#5F6368]">{line.label}</span>
                            <span
                              className={`font-medium tabular-money ${
                                line.amountSen < 0 ? 'text-[#1F6F5C]' : 'text-[#111111]'
                              }`}
                            >
                              <MoneyText sen={line.amountSen} signed={line.amountSen < 0} />
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}

                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#F1F2F3] pt-3">
                      {stmt.pendingSubmissionCount > 0 && (
                        <button
                          type="button"
                          onClick={() => onJumpToReceipts(stmt.tenantId)}
                          className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-md border border-[#FDE68A] bg-[#FEF3C7] px-3 text-xs font-semibold text-[#92400E]"
                        >
                          Review ({stmt.pendingSubmissionCount})
                        </button>
                      )}
                      {!stmt.isHouseLead && (
                        <button
                          type="button"
                          onClick={() => openManualModal(stmt)}
                          className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-md border border-[#E8E8E8] bg-white px-3 text-xs font-medium text-[#111111] hover:bg-[#F4F5F6]"
                        >
                          <Banknote className="h-3.5 w-3.5" />
                          Record Cash
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onJumpToMiscAdjust(stmt.tenantId)}
                        className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-md border border-[#E8E8E8] bg-white px-3 text-xs font-medium text-[#5F6368] hover:bg-[#F4F5F6]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Misc
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Record Cash / Manual Payment Modal */}
      <ModalSheet
        open={Boolean(manualPayStmt)}
        onClose={() => setManualPayStmt(null)}
        title={manualPayStmt ? `Record Payment — ${manualPayStmt.tenantName}` : 'Record Payment'}
        subtitle={`Manually credit a cash or direct bank payment to ${activeCycle.label}.`}
        maxWidthClass="sm:max-w-md"
      >
        {manualPayStmt && (
          <form onSubmit={handleSaveManualPayment} className="space-y-4">
            {manualError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{manualError}</span>
              </div>
            )}

            <div className="flex items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-xs">
              <span className="text-zinc-600">Current Remaining Due</span>
              <span className="font-semibold text-zinc-900 tabular-money">
                <MoneyText sen={manualPayStmt.balanceSen} />
              </span>
            </div>

            <div>
              <label htmlFor="manual-rm" className="block text-xs font-medium text-zinc-700">
                Amount Received (RM)
              </label>
              <div className="relative mt-1.5">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-zinc-400">
                  RM
                </span>
                <input
                  id="manual-rm"
                  type="text"
                  inputMode="decimal"
                  value={manualAmountRm}
                  onChange={(e) => setManualAmountRm(e.target.value)}
                  placeholder="0.00"
                  required
                  className="min-h-[44px] w-full rounded-xl border border-zinc-200 bg-white pl-11 pr-3 text-base font-medium text-zinc-900 tabular-money focus:border-zinc-900 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="manual-note" className="block text-xs font-medium text-zinc-700">
                Note (Optional)
              </label>
              <input
                id="manual-note"
                type="text"
                value={manualNote}
                onChange={(e) => setManualNote(e.target.value)}
                placeholder="e.g. Paid cash in person"
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
            </div>

            {manualUncreditedDepositSen > 0 && (
              <div className="space-y-2.5 rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] p-3 text-xs text-[#14532D]">
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={manualCreditDeposit}
                    onChange={(e) => setManualCreditDeposit(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded accent-[#1F6F5C]"
                  />
                  <span>
                    Credit{' '}
                    <strong className="tabular-money">
                      {formatRm(manualUncreditedDepositSen)}
                    </strong>{' '}
                    to {manualPayStmt.tenantName}&apos;s Deposit Counter
                  </span>
                </label>

                {manualCreditDeposit && manualEligibleRecipients.length > 0 && (
                  <>
                    <label className="flex cursor-pointer items-start gap-2.5 border-t border-[#BBF7D0]/80 pt-2">
                      <input
                        type="checkbox"
                        checked={manualSplitDeposit}
                        onChange={(e) => setManualSplitDeposit(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded accent-[#1F6F5C]"
                      />
                      <span>
                        Split{' '}
                        <strong className="tabular-money">
                          {formatCompactRm(manualUncreditedDepositSen)}
                        </strong>{' '}
                        equally among {manualEligibleRecipients.length} existing holder
                        {manualEligibleRecipients.length === 1 ? '' : 's'}
                      </span>
                    </label>

                    {manualSplitPreview && (
                      <>
                        <div className="space-y-1 rounded-md border border-[#BBF7D0] bg-white p-2.5 text-[11px] text-[#111111]">
                          <div className="flex items-center justify-between gap-2 tabular-money">
                            <span className="font-medium">
                              {manualSplitPreview.payerName} (new)
                            </span>
                            <span>
                              {formatRm(manualSplitPreview.payerBefore)} →{' '}
                              <strong>{formatRm(manualSplitPreview.payerAfter)}</strong>
                            </span>
                          </div>
                          {manualSplitPreview.rows.map((row) => (
                            <div
                              key={row.tenant.id}
                              className="flex items-center justify-between gap-2 tabular-money"
                            >
                              <span className="truncate font-medium">{row.tenant.name}</span>
                              <span className="shrink-0">
                                {formatRm(row.beforeSen)} →{' '}
                                <strong>{formatRm(row.afterSen)}</strong>{' '}
                                <span className="font-semibold text-[#1F6F5C]">
                                  (Gets +{formatCompactRm(row.shareSen)})
                                </span>
                              </span>
                            </div>
                          ))}
                        </div>

                        <label className="flex cursor-pointer items-start gap-2 pt-0.5 text-[11px] text-[#14532D]">
                          <input
                            type="checkbox"
                            checked={manualBillCredit}
                            onChange={(e) => setManualBillCredit(e.target.checked)}
                            className="mt-0.5 h-3.5 w-3.5 rounded accent-[#1F6F5C]"
                          />
                          <span>
                            Also deduct{' '}
                            <strong className="tabular-money">
                              {formatCompactRm(manualSplitPreview.firstShareSen)}
                            </strong>{' '}
                            credit from their {activeCycle.label} bill
                          </span>
                        </label>
                      </>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 border-t border-zinc-100 pt-3">
              <button
                type="button"
                onClick={() => setManualPayStmt(null)}
                disabled={savingManual}
                className="min-h-[42px] rounded-md border border-[#D1D5DB] bg-white px-4 text-sm font-medium text-[#111111] hover:bg-[#F4F5F6]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingManual}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-md bg-[#111111] px-4 text-sm font-medium text-white hover:bg-[#27272A] disabled:opacity-50"
              >
                {savingManual && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{savingManual ? 'Saving...' : 'Confirm Manual Payment'}</span>
              </button>
            </div>
          </form>
        )}
      </ModalSheet>

      {/* Delete Billing Month Confirmation Modal */}
      <ModalSheet
        open={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        title={`Delete ${activeCycle.label}?`}
        subtitle="Removes this billing month and all of its bill items, receipts, and payment entries."
        maxWidthClass="sm:max-w-md"
      >
        <div className="space-y-4">
          {deleteError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-[#FECACA] bg-[#FEE2E2] px-3 py-2 text-xs text-[#991B1B]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{deleteError}</span>
            </div>
          )}

          <p className="text-xs leading-relaxed text-[#5F6368]">
            Deposit balances and deposit audit logs are kept intact.{' '}
            {allCycles.length === 1
              ? 'Note: this is your only billing month — you can create a new month right after deleting it.'
              : 'You can create it again later if needed.'}
          </p>

          {carryOversFromActiveCount > 0 && (
            <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-[#E8E8E8] bg-[#F9FAFB] p-3 text-xs text-[#111111]">
              <input
                type="checkbox"
                checked={removeCarryOvers}
                onChange={(e) => setRemoveCarryOvers(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-[#111111]"
              />
              <span>
                Also remove {carryOversFromActiveCount} carry-over balance item
                {carryOversFromActiveCount === 1 ? '' : 's'} created from {activeCycle.label} in
                later months
              </span>
            </label>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-[#E8E8E8] pt-3">
            <button
              type="button"
              onClick={() => setDeleteModalOpen(false)}
              disabled={deletingCycle}
              className="min-h-[40px] rounded-md border border-[#D1D5DB] bg-white px-4 text-sm font-medium text-[#111111] hover:bg-[#F4F5F6]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteCycle()}
              disabled={deletingCycle}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-md bg-[#991B1B] px-4 text-sm font-medium text-white hover:bg-[#7F1D1D] disabled:opacity-50"
            >
              {deletingCycle && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{deletingCycle ? 'Deleting...' : `Delete ${activeCycle.label}`}</span>
            </button>
          </div>
        </div>
      </ModalSheet>
    </div>
  );
}
