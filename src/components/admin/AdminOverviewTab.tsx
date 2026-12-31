import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Banknote,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  LockOpen,
  Plus,
} from 'lucide-react';
import type {
  BillingCycle,
  CycleOverview,
  PaymentSubmission,
  Tenant,
  TenantStatement,
} from '../../../shared/types';
import { recordManualPayment, updateCycle } from '../../lib/api';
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
  overview: CycleOverview | null;
  tenants: Tenant[];
  submissions: PaymentSubmission[];
  onJumpToReceipts: (tenantId?: string) => void;
  onJumpToMiscAdjust: (tenantId: string) => void;
  onOpenNewMonth: () => void;
}

export function AdminOverviewTab({
  activeCycle,
  overview,
  tenants,
  submissions,
  onJumpToReceipts,
  onJumpToMiscAdjust,
  onOpenNewMonth,
}: AdminOverviewTabProps) {
  const [manualPayStmt, setManualPayStmt] = useState<TenantStatement | null>(null);
  const [manualAmountRm, setManualAmountRm] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [savingManual, setSavingManual] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  const [togglingCycleStatus, setTogglingCycleStatus] = useState(false);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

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

  const openManualModal = (stmt: TenantStatement) => {
    setManualPayStmt(stmt);
    setManualAmountRm(stmt.balanceSen > 0 ? senToEditableRm(stmt.balanceSen) : '');
    setManualNote('Cash / direct transfer');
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

    setSavingManual(true);
    try {
      await recordManualPayment({
        cycleId: activeCycle.id,
        tenantId: manualPayStmt.tenantId,
        amountSen,
        note: manualNote.trim() || undefined,
      });
      setManualPayStmt(null);
      setBannerMessage(`Recorded manual payment for ${manualPayStmt.tenantName}.`);
    } catch (err) {
      setManualError(extractErrorMessage(err, 'Failed to record manual payment.'));
    } finally {
      setSavingManual(false);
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
              className="h-full rounded-full bg-emerald-600 transition-all duration-300"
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
              'Excludes House Lead self-settled share'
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

        <button
          type="button"
          onClick={handleToggleCycleStatus}
          disabled={togglingCycleStatus}
          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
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
            {/* Desktop Hairline Table */}
            <div className="hidden overflow-hidden rounded-xl border border-zinc-200 bg-white lg:block">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-zinc-200 bg-zinc-50/70 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                      <th className="px-4 py-3">Tenant</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Formula Breakdown</th>
                      <th className="px-4 py-3 text-right">Total</th>
                      <th className="px-4 py-3 text-right">Paid</th>
                      <th className="px-4 py-3 text-right">Leftover</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {overview.statements.map((stmt) => {
                      const roomLabel = tenantsById[stmt.tenantId]?.roomLabel;
                      return (
                        <tr key={stmt.tenantId} className="hover:bg-zinc-50/50">
                          <td className="px-4 py-3.5 align-top">
                            <div className="font-medium text-zinc-900">{stmt.tenantName}</div>
                            <div className="mt-0.5 flex items-center gap-1.5">
                              {roomLabel && (
                                <span className="text-[11px] text-zinc-500">{roomLabel}</span>
                              )}
                              {stmt.isHouseLead && (
                                <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600">
                                  House Lead
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="px-4 py-3.5 align-top">
                            <StatusPill status={stmt.status} compact />
                            {stmt.pendingSubmissionCount > 0 && (
                              <p className="mt-1 flex items-center gap-1 text-[11px] text-amber-700">
                                <Clock className="h-3 w-3" />
                                {stmt.pendingSubmissionCount} pending
                              </p>
                            )}
                          </td>

                          <td className="max-w-xs px-4 py-3.5 align-top">
                            <div className="rounded-md bg-zinc-50 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-zinc-700">
                              {stmt.formulaString}
                            </div>
                          </td>

                          <td className="px-4 py-3.5 text-right align-top font-medium text-zinc-900 tabular-money">
                            <MoneyText sen={stmt.totalDueSen} />
                          </td>

                          <td className="px-4 py-3.5 text-right align-top text-emerald-700 tabular-money">
                            {stmt.isHouseLead ? (
                              <span className="text-zinc-400">—</span>
                            ) : (
                              <MoneyText sen={stmt.confirmedPaidSen} />
                            )}
                          </td>

                          <td className="px-4 py-3.5 text-right align-top font-semibold tabular-money">
                            {stmt.isHouseLead ? (
                              <span className="text-zinc-400">—</span>
                            ) : stmt.balanceSen < 0 ? (
                              <span className="text-emerald-700">
                                <MoneyText sen={stmt.balanceSen} signed />
                              </span>
                            ) : (
                              <span
                                className={
                                  stmt.balanceSen > 0 ? 'text-zinc-900' : 'text-emerald-700'
                                }
                              >
                                <MoneyText sen={stmt.balanceSen} />
                              </span>
                            )}
                          </td>

                          <td className="px-4 py-3.5 text-right align-top">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {stmt.pendingSubmissionCount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => onJumpToReceipts(stmt.tenantId)}
                                  className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 text-xs font-medium text-amber-800 hover:bg-amber-100"
                                >
                                  Review
                                </button>
                              )}
                              {!stmt.isHouseLead && (
                                <button
                                  type="button"
                                  onClick={() => openManualModal(stmt)}
                                  className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900"
                                >
                                  <Banknote className="h-3.5 w-3.5" />
                                  Cash
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onJumpToMiscAdjust(stmt.tenantId)}
                                className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900"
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
                return (
                  <article
                    key={stmt.tenantId}
                    className="rounded-xl border border-zinc-200 bg-white p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-semibold text-zinc-900">
                            {stmt.tenantName}
                          </h3>
                          {roomLabel && (
                            <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-600">
                              {roomLabel}
                            </span>
                          )}
                          {stmt.isHouseLead && (
                            <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600">
                              House Lead
                            </span>
                          )}
                        </div>
                      </div>
                      <StatusPill status={stmt.status} compact />
                    </div>

                    <div className="mt-2.5 rounded-lg bg-zinc-50 px-3 py-2 font-mono text-xs text-zinc-700 overflow-x-auto whitespace-nowrap ledger-scroll">
                      {stmt.formulaString}
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                      <div>
                        <p className="text-zinc-500">Total</p>
                        <p className="font-semibold text-zinc-900 tabular-money">
                          <MoneyText sen={stmt.totalDueSen} />
                        </p>
                      </div>
                      <div>
                        <p className="text-zinc-500">Paid</p>
                        <p className="font-medium text-emerald-700 tabular-money">
                          {stmt.isHouseLead ? '—' : <MoneyText sen={stmt.confirmedPaidSen} />}
                        </p>
                      </div>
                      <div>
                        <p className="text-zinc-500">Leftover</p>
                        <p
                          className={`font-semibold tabular-money ${
                            stmt.isHouseLead
                              ? 'text-zinc-400'
                              : stmt.balanceSen > 0
                                ? 'text-zinc-900'
                                : 'text-emerald-700'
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

                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-3">
                      {stmt.pendingSubmissionCount > 0 && (
                        <button
                          type="button"
                          onClick={() => onJumpToReceipts(stmt.tenantId)}
                          className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 text-xs font-semibold text-amber-800"
                        >
                          Review ({stmt.pendingSubmissionCount})
                        </button>
                      )}
                      {!stmt.isHouseLead && (
                        <button
                          type="button"
                          onClick={() => openManualModal(stmt)}
                          className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-50"
                        >
                          <Banknote className="h-3.5 w-3.5" />
                          Record Cash
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onJumpToMiscAdjust(stmt.tenantId)}
                        className="inline-flex min-h-[40px] items-center justify-center gap-1 rounded-xl border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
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

            <div className="flex items-center justify-end gap-2 border-t border-zinc-100 pt-3">
              <button
                type="button"
                onClick={() => setManualPayStmt(null)}
                disabled={savingManual}
                className="min-h-[42px] rounded-xl border border-zinc-200 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingManual}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
              >
                {savingManual && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{savingManual ? 'Saving...' : 'Confirm Manual Payment'}</span>
              </button>
            </div>
          </form>
        )}
      </ModalSheet>
    </div>
  );
}
