import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Plus, Trash2, UserMinus } from 'lucide-react';
import { computeMoveOutSettlement } from '../../../shared/calculator';
import type {
  AdminTenantWithToken,
  BillingCycle,
  MoveOutDeductionItem,
  MoveOutSettlementResult,
  TenantStatement,
} from '../../../shared/types';
import { settleTenantMoveOut } from '../../lib/api';
import { ModalSheet } from '../shared/ModalSheet';
import { MoneyText } from '../shared/MoneyText';
import { extractErrorMessage, parseRmInputToSen } from './adminUtils';

export interface MoveOutModalProps {
  open: boolean;
  onClose: () => void;
  tenant: AdminTenantWithToken | null;
  activeCycle: BillingCycle | null;
  statement: TenantStatement | null;
  onSettled: () => Promise<void> | void;
}

interface EditableDeductionRow {
  id: string;
  label: string;
  amountRm: string;
}

const QUICK_DEDUCTIONS = [
  { label: 'Deep cleaning', defaultRm: '50.00' },
  { label: 'Key / access card replacement', defaultRm: '25.00' },
  { label: 'Final utilities adjustment', defaultRm: '30.00' },
];

export function MoveOutModal({
  open,
  onClose,
  tenant,
  activeCycle,
  statement,
  onSettled,
}: MoveOutModalProps) {
  const [moveOutDate, setMoveOutDate] = useState('');
  const [deductionRows, setDeductionRows] = useState<EditableDeductionRow[]>([]);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [completedResult, setCompletedResult] = useState<MoveOutSettlementResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setMoveOutDate(new Date().toISOString().slice(0, 10));
    setDeductionRows([]);
    setNote('');
    setError(null);
    setCompletedResult(null);
  }, [open, tenant?.id]);

  const parsedDeductions = useMemo<MoveOutDeductionItem[]>(() => {
    const out: MoveOutDeductionItem[] = [];
    for (const row of deductionRows) {
      const sen = parseRmInputToSen(row.amountRm, false);
      if (sen !== null && sen > 0) {
        out.push({
          id: row.id,
          label: row.label.trim() || 'Move-out deduction',
          amountSen: sen,
        });
      }
    }
    return out;
  }, [deductionRows]);

  const unpaidBalanceSen = useMemo(() => {
    if (!statement || statement.isHouseLead || statement.isCarriedForward) return 0;
    return statement.balanceSen;
  }, [statement]);

  const liveSettlement = useMemo(() => {
    if (!tenant) return null;
    return computeMoveOutSettlement({
      tenantId: tenant.id,
      tenantName: tenant.name,
      heldDepositSen: tenant.depositBalanceSen,
      unpaidBalanceSen,
      deductions: parsedDeductions,
    });
  }, [tenant, unpaidBalanceSen, parsedDeductions]);

  const addDeductionRow = (presetLabel = '', presetRm = '') => {
    setDeductionRows((prev) => [
      ...prev,
      {
        id: `ded-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label: presetLabel,
        amountRm: presetRm,
      },
    ]);
  };

  const updateRow = (id: string, patch: Partial<EditableDeductionRow>) => {
    setDeductionRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removeRow = (id: string) => {
    setDeductionRows((prev) => prev.filter((r) => r.id !== id));
  };

  const handleFinalize = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenant || !activeCycle) return;
    setError(null);

    // Validate non-empty rows have valid positive RM amounts
    for (const row of deductionRows) {
      if (row.label.trim() || row.amountRm.trim()) {
        const parsed = parseRmInputToSen(row.amountRm, false);
        if (parsed === null) {
          setError(`Enter a valid RM amount for "${row.label || 'deduction'}".`);
          return;
        }
      }
    }

    setSubmitting(true);
    try {
      const result = await settleTenantMoveOut(tenant.id, {
        cycleId: activeCycle.id,
        deductions: parsedDeductions,
        note: note.trim() || undefined,
        moveOutDate: moveOutDate || undefined,
      });
      setCompletedResult(result);
      await onSettled();
    } catch (err) {
      setError(extractErrorMessage(err, 'Unable to finalize move-out settlement.'));
    } finally {
      setSubmitting(false);
    }
  };

  if (!tenant) return null;

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={completedResult ? 'Move-Out Finalized' : `Move-Out Settlement — ${tenant.name}`}
      subtitle={
        completedResult
          ? `${tenant.name} has been archived and their personal link has been deactivated.`
          : `Settle deposit against ${activeCycle?.label ?? 'current'} balance and any move-out deductions.`
      }
      maxWidthClass="sm:max-w-lg"
    >
      {completedResult ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
            <div className="flex items-center gap-2 text-emerald-800">
              <CheckCircle2 className="h-5 w-5 shrink-0" />
              <p className="text-sm font-semibold">Settlement recorded</p>
            </div>
            <pre className="mt-3 whitespace-pre-wrap rounded-lg border border-emerald-200/80 bg-white p-3 font-mono text-xs text-zinc-800">
              {completedResult.summaryText}
            </pre>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] rounded-xl bg-zinc-900 px-5 text-sm font-medium text-white hover:bg-zinc-800"
            >
              Done
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleFinalize} className="space-y-5">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Deposit & Current Balance Snapshot */}
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5">
              <p className="text-xs text-zinc-500">Deposit Held</p>
              <p className="mt-1 text-lg font-semibold text-zinc-900 tabular-money">
                <MoneyText sen={tenant.depositBalanceSen} />
              </p>
            </div>

            <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5">
              <p className="text-xs text-zinc-500">
                {activeCycle ? `${activeCycle.label} Balance` : 'Current Balance'}
              </p>
              <p
                className={`mt-1 text-lg font-semibold tabular-money ${
                  unpaidBalanceSen > 0
                    ? 'text-rose-700'
                    : unpaidBalanceSen < 0
                      ? 'text-emerald-700'
                      : 'text-zinc-900'
                }`}
              >
                {unpaidBalanceSen > 0 ? (
                  <>
                    -<MoneyText sen={unpaidBalanceSen} />
                  </>
                ) : unpaidBalanceSen < 0 ? (
                  <>
                    +<MoneyText sen={Math.abs(unpaidBalanceSen)} />
                  </>
                ) : (
                  <MoneyText sen={0} />
                )}
              </p>
              <p className="mt-0.5 text-[11px] text-zinc-500">
                {statement?.isCarriedForward
                  ? 'Already carried forward'
                  : unpaidBalanceSen > 0
                    ? 'Deducted from deposit'
                    : unpaidBalanceSen < 0
                      ? 'Overpayment credit added'
                      : 'No unpaid balance'}
              </p>
            </div>
          </div>

          {/* Move-out date */}
          <div>
            <label htmlFor="move-out-date" className="block text-xs font-medium text-zinc-700">
              Move-Out Date
            </label>
            <input
              id="move-out-date"
              type="date"
              value={moveOutDate}
              onChange={(e) => setMoveOutDate(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
            />
          </div>

          {/* Custom Deductions */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-zinc-800">Custom Deductions (Optional)</p>
              <button
                type="button"
                onClick={() => addDeductionRow()}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Deduction
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {QUICK_DEDUCTIONS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => addDeductionRow(preset.label, preset.defaultRm)}
                  className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[11px] font-medium text-zinc-600 hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-900"
                >
                  + {preset.label}
                </button>
              ))}
            </div>

            {deductionRows.length > 0 && (
              <div className="space-y-2">
                {deductionRows.map((row) => (
                  <div key={row.id} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={row.label}
                      onChange={(e) => updateRow(row.id, { label: e.target.value })}
                      placeholder="Reason (e.g. Room cleaning)"
                      className="min-h-[40px] flex-1 rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                    />
                    <div className="relative w-32 shrink-0">
                      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-zinc-400">
                        RM
                      </span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={row.amountRm}
                        onChange={(e) => updateRow(row.id, { amountRm: e.target.value })}
                        placeholder="0.00"
                        className="min-h-[40px] w-full rounded-xl border border-zinc-200 bg-white pl-9 pr-3 text-right text-sm text-zinc-900 tabular-money focus:border-zinc-900 focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => removeRow(row.id)}
                      aria-label="Remove deduction"
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-200 text-zinc-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Note */}
          <div>
            <label htmlFor="move-out-note" className="block text-xs font-medium text-zinc-700">
              Settlement Note (Optional)
            </label>
            <input
              id="move-out-note"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Refunded via DuitNow on 31 Dec"
              className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
            />
          </div>

          {/* Live Settlement Result Card */}
          {liveSettlement && (
            <div
              className={`rounded-xl border p-4 ${
                liveSettlement.direction === 'REFUND_TO_TENANT'
                  ? 'border-emerald-200 bg-emerald-50/70'
                  : liveSettlement.direction === 'TENANT_OWES'
                    ? 'border-rose-200 bg-rose-50/70'
                    : 'border-zinc-200 bg-zinc-50'
              }`}
            >
              <div className="space-y-1.5 text-xs text-zinc-700">
                <div className="flex justify-between">
                  <span>Held deposit</span>
                  <span className="font-medium tabular-money">
                    <MoneyText sen={liveSettlement.heldDepositSen} />
                  </span>
                </div>
                {liveSettlement.unpaidBalanceSen !== 0 && (
                  <div className="flex justify-between">
                    <span>
                      {liveSettlement.unpaidBalanceSen > 0
                        ? 'Less unpaid bills'
                        : 'Plus overpayment credit'}
                    </span>
                    <span className="font-medium tabular-money">
                      <MoneyText sen={-liveSettlement.unpaidBalanceSen} signed />
                    </span>
                  </div>
                )}
                {liveSettlement.deductionsTotalSen > 0 && (
                  <div className="flex justify-between">
                    <span>Less deductions ({liveSettlement.deductions.length})</span>
                    <span className="font-medium text-rose-700 tabular-money">
                      -<MoneyText sen={liveSettlement.deductionsTotalSen} />
                    </span>
                  </div>
                )}
              </div>

              <div className="mt-3 flex items-center justify-between border-t border-black/10 pt-3">
                <span className="text-sm font-semibold text-zinc-900">
                  {liveSettlement.direction === 'REFUND_TO_TENANT'
                    ? 'Net Refund Due to Tenant'
                    : liveSettlement.direction === 'TENANT_OWES'
                      ? 'Remaining Amount Tenant Owes'
                      : 'Final Settlement'}
                </span>
                <span
                  className={`text-lg font-bold tabular-money ${
                    liveSettlement.direction === 'REFUND_TO_TENANT'
                      ? 'text-emerald-700'
                      : liveSettlement.direction === 'TENANT_OWES'
                        ? 'text-rose-700'
                        : 'text-zinc-900'
                  }`}
                >
                  <MoneyText sen={Math.abs(liveSettlement.netRefundSen)} />
                </span>
              </div>
            </div>
          )}

          <p className="text-xs text-zinc-500">
            Finalizing records deposit deductions/refunds, archives {tenant.name} under Moved-Out,
            and revokes their personal upload link.
          </p>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-zinc-100 pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="min-h-[42px] rounded-xl border border-zinc-200 bg-white px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !activeCycle}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <UserMinus className="h-4 w-4" />
              )}
              <span>
                {submitting ? 'Finalizing...' : 'Finalize Move-Out & Archive Tenant'}
              </span>
            </button>
          </div>
        </form>
      )}
    </ModalSheet>
  );
}
