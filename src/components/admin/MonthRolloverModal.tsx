import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, ArrowRight, CalendarPlus, Loader2 } from 'lucide-react';
import { computeCycleOverview, computeRolloverCandidates } from '../../../shared/calculator';
import type {
  BillItem,
  BillingCycle,
  CycleId,
  FixedBillTemplate,
  HouseSettings,
  LedgerTransaction,
  PaymentSubmission,
  RoundingMode,
  Tenant,
} from '../../../shared/types';
import { applyRollover, createCycle } from '../../lib/api';
import { ModalSheet } from '../shared/ModalSheet';
import { MoneyText } from '../shared/MoneyText';
import {
  buildCycleMetadata,
  extractErrorMessage,
  sortCyclesDesc,
  suggestNextCycle,
} from './adminUtils';

export interface MonthRolloverModalProps {
  open: boolean;
  onClose: () => void;
  cycles: BillingCycle[];
  tenants: Tenant[];
  fixedBills: FixedBillTemplate[];
  billItems: BillItem[];
  ledgerTransactions: LedgerTransaction[];
  submissions: PaymentSubmission[];
  settings: HouseSettings | null;
  currentCycleId: CycleId | null;
  onCycleCreated: (cycleId: CycleId) => void;
}

type ModalMode = 'create' | 'rollover_existing';

export function MonthRolloverModal({
  open,
  onClose,
  cycles,
  tenants,
  fixedBills,
  billItems,
  ledgerTransactions,
  submissions,
  settings,
  currentCycleId,
  onCycleCreated,
}: MonthRolloverModalProps) {
  const sortedCycles = useMemo(() => sortCyclesDesc(cycles), [cycles]);
  const dueDay = settings?.dueDayOfMonth ?? 1;

  const [mode, setMode] = useState<ModalMode>('create');
  const [cycleId, setCycleId] = useState('');
  const [label, setLabel] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [roundingMode, setRoundingMode] = useState<RoundingMode>('smart');
  const [populateRent, setPopulateRent] = useState(true);
  const [populateFixedBills, setPopulateFixedBills] = useState(true);

  const [sourceCycleId, setSourceCycleId] = useState<CycleId>('');
  const [targetExistingCycleId, setTargetExistingCycleId] = useState<CycleId>('');
  const [selectedTenantIds, setSelectedTenantIds] = useState<Record<string, boolean>>({});
  const [lockSourceStatements, setLockSourceStatements] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset form defaults when modal opens
  useEffect(() => {
    if (!open) return;
    setError(null);
    setMode('create');

    const suggested = suggestNextCycle(sortedCycles, dueDay);
    setCycleId(suggested.id);
    setLabel(suggested.label);
    setDueDate(suggested.dueDate);
    setRoundingMode(settings?.defaultRoundingMode ?? 'smart');
    setPopulateRent(true);
    setPopulateFixedBills(true);
    setLockSourceStatements(true);

    const defaultSource =
      currentCycleId && sortedCycles.some((c) => c.id === currentCycleId)
        ? currentCycleId
        : sortedCycles[0]?.id ?? '';
    setSourceCycleId(defaultSource);

    if (sortedCycles.length >= 2) {
      setTargetExistingCycleId(sortedCycles[0].id);
      if (defaultSource === sortedCycles[0].id) {
        setSourceCycleId(sortedCycles[1].id);
      }
    } else {
      setTargetExistingCycleId(sortedCycles[0]?.id ?? '');
    }
  }, [open, sortedCycles, dueDay, settings?.defaultRoundingMode, currentCycleId]);

  const effectiveSourceCycleId =
    mode === 'create'
      ? currentCycleId && sortedCycles.some((c) => c.id === currentCycleId)
        ? currentCycleId
        : sortedCycles[0]?.id ?? ''
      : sourceCycleId;

  const sourceCycle = useMemo(
    () => sortedCycles.find((c) => c.id === effectiveSourceCycleId) ?? null,
    [sortedCycles, effectiveSourceCycleId],
  );

  const rolloverCandidates = useMemo(() => {
    if (!sourceCycle) return [];
    const carriedSet = new Set<string>();
    for (const tx of ledgerTransactions) {
      if (tx.cycleId === sourceCycle.id && tx.type === 'CARRYOVER_SETTLED') {
        carriedSet.add(tx.tenantId);
      }
    }
    const prevOverview = computeCycleOverview({
      cycleId: sourceCycle.id,
      tenants,
      billItems,
      ledgerTransactions,
      submissions,
      roundingMode: sourceCycle.roundingMode ?? settings?.defaultRoundingMode ?? 'smart',
      carriedForwardTenantIds: carriedSet,
    });
    return computeRolloverCandidates(prevOverview.statements, sourceCycle.id);
  }, [
    sourceCycle,
    tenants,
    billItems,
    ledgerTransactions,
    submissions,
    settings?.defaultRoundingMode,
  ]);

  // Pre-select candidates when source cycle changes
  useEffect(() => {
    if (!open) return;
    const next: Record<string, boolean> = {};
    for (const cand of rolloverCandidates) {
      next[cand.tenantId] = cand.selectedByDefault;
    }
    setSelectedTenantIds(next);
  }, [open, effectiveSourceCycleId, rolloverCandidates]);

  const activeRentTenantsCount = useMemo(
    () => tenants.filter((t) => t.status === 'active' && t.baseRentSen > 0).length,
    [tenants],
  );

  const activeFixedBillsCount = useMemo(
    () => fixedBills.filter((fb) => fb.active).length,
    [fixedBills],
  );

  const cycleAlreadyExists = useMemo(
    () => sortedCycles.some((c) => c.id === cycleId.trim()),
    [sortedCycles, cycleId],
  );

  const selectedRolloverIds = useMemo(
    () =>
      rolloverCandidates
        .filter((c) => Boolean(selectedTenantIds[c.tenantId]))
        .map((c) => c.tenantId),
    [rolloverCandidates, selectedTenantIds],
  );

  const handleMonthInputChange = (val: string) => {
    setCycleId(val);
    const match = /^(\d{4})-(\d{2})$/.exec(val);
    if (match) {
      const meta = buildCycleMetadata(Number(match[1]), Number(match[2]), dueDay);
      setLabel(meta.label);
      setDueDate(meta.dueDate);
    }
  };

  const toggleCandidate = (tenantId: string) => {
    setSelectedTenantIds((prev) => ({ ...prev, [tenantId]: !prev[tenantId] }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'create') {
      const cleanId = cycleId.trim();
      if (!/^\d{4}-\d{2}$/.test(cleanId)) {
        setError('Please enter a valid month in YYYY-MM format.');
        return;
      }
      if (cycleAlreadyExists) {
        setError(`Billing cycle ${cleanId} already exists.`);
        return;
      }
      if (!label.trim()) {
        setError('Please enter a month label (for example, January 2027).');
        return;
      }

      setSubmitting(true);
      try {
        const created = await createCycle({
          id: cleanId,
          label: label.trim(),
          dueDate: dueDate || `${cleanId}-01`,
          roundingMode,
          populateRent,
          populateFixedBills,
          rolloverFromCycleId:
            sourceCycle && selectedRolloverIds.length > 0 ? sourceCycle.id : null,
          rolloverTenantIds: selectedRolloverIds,
          lockSourceStatements,
        });
        onCycleCreated(created.id);
        onClose();
      } catch (err) {
        setError(extractErrorMessage(err, 'Failed to create billing month.'));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // Rollover into existing month
    if (!sourceCycleId || !targetExistingCycleId || sourceCycleId === targetExistingCycleId) {
      setError('Choose two different billing months for source and target.');
      return;
    }
    if (selectedRolloverIds.length === 0) {
      setError('Select at least one housemate balance to carry over.');
      return;
    }

    setSubmitting(true);
    try {
      await applyRollover({
        sourceCycleId,
        targetCycleId: targetExistingCycleId,
        tenantIds: selectedRolloverIds,
        lockSourceStatements,
      });
      onCycleCreated(targetExistingCycleId);
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err, 'Failed to apply balance rollover.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={mode === 'create' ? 'New Billing Month' : 'Carry Over Balances'}
      subtitle={
        mode === 'create'
          ? 'Create the next monthly ledger and optionally pull forward unpaid or credit balances.'
          : 'Transfer leftover balances from an earlier month into another month.'
      }
      maxWidthClass="sm:max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        {sortedCycles.length >= 2 && (
          <div className="grid grid-cols-2 rounded-xl border border-zinc-200 bg-zinc-100/80 p-1">
            <button
              type="button"
              onClick={() => {
                setMode('create');
                setError(null);
              }}
              className={`min-h-[38px] rounded-lg px-3 text-xs font-medium transition-colors ${
                mode === 'create'
                  ? 'bg-white text-zinc-900 shadow-xs'
                  : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              Create New Month
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('rollover_existing');
                setError(null);
              }}
              className={`min-h-[38px] rounded-lg px-3 text-xs font-medium transition-colors ${
                mode === 'rollover_existing'
                  ? 'bg-white text-zinc-900 shadow-xs'
                  : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              Rollover Existing
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {mode === 'create' ? (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="cycle-month"
                  className="block text-xs font-medium text-zinc-700"
                >
                  Month (YYYY-MM)
                </label>
                <input
                  id="cycle-month"
                  type="month"
                  value={cycleId}
                  onChange={(e) => handleMonthInputChange(e.target.value)}
                  required
                  className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                />
                {cycleAlreadyExists && (
                  <p className="mt-1 text-[11px] text-rose-600">
                    This month already exists. Pick another month.
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="cycle-due-date"
                  className="block text-xs font-medium text-zinc-700"
                >
                  Due Date
                </label>
                <input
                  id="cycle-due-date"
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  required
                  className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="cycle-label"
                  className="block text-xs font-medium text-zinc-700"
                >
                  Display Label
                </label>
                <input
                  id="cycle-label"
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="January 2027"
                  required
                  className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="cycle-rounding"
                  className="block text-xs font-medium text-zinc-700"
                >
                  Split Rounding
                </label>
                <select
                  id="cycle-rounding"
                  value={roundingMode}
                  onChange={(e) => setRoundingMode(e.target.value as RoundingMode)}
                  className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                >
                  <option value="smart">Smart (.33 kept, .38 → .40)</option>
                  <option value="exact">Exact sen</option>
                  <option value="round_up_10">Always round up 10 sen</option>
                </select>
              </div>
            </div>

            {/* Auto-populate toggles */}
            <div className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5">
              <p className="text-xs font-semibold text-zinc-800">Auto-populate bills</p>

              <label className="flex cursor-pointer items-center justify-between gap-3 py-1">
                <span className="flex items-center gap-2.5 text-sm text-zinc-800">
                  <input
                    type="checkbox"
                    checked={populateRent}
                    onChange={(e) => setPopulateRent(e.target.checked)}
                    className="h-4 w-4 rounded border-zinc-300 accent-zinc-900"
                  />
                  <span>Populate active tenants&apos; rent</span>
                </span>
                <span className="text-xs text-zinc-500 tabular-money">
                  {activeRentTenantsCount} tenant{activeRentTenantsCount === 1 ? '' : 's'}
                </span>
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-3 py-1">
                <span className="flex items-center gap-2.5 text-sm text-zinc-800">
                  <input
                    type="checkbox"
                    checked={populateFixedBills}
                    onChange={(e) => setPopulateFixedBills(e.target.checked)}
                    className="h-4 w-4 rounded border-zinc-300 accent-zinc-900"
                  />
                  <span>Populate recurring fixed bills</span>
                </span>
                <span className="text-xs text-zinc-500 tabular-money">
                  {activeFixedBillsCount} template{activeFixedBillsCount === 1 ? '' : 's'}
                </span>
              </label>
            </div>
          </>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="rollover-source" className="block text-xs font-medium text-zinc-700">
                From Month
              </label>
              <select
                id="rollover-source"
                value={sourceCycleId}
                onChange={(e) => setSourceCycleId(e.target.value)}
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              >
                {sortedCycles.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label} ({c.id})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="rollover-target" className="block text-xs font-medium text-zinc-700">
                Into Month
              </label>
              <select
                id="rollover-target"
                value={targetExistingCycleId}
                onChange={(e) => setTargetExistingCycleId(e.target.value)}
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              >
                {sortedCycles.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label} ({c.id})
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* Rollover Candidates Section */}
        {sourceCycle && (
          <div className="space-y-2.5 rounded-xl border border-zinc-200 bg-white p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-zinc-900">
                  Carry-over from {sourceCycle.label}
                </p>
                <p className="text-[11px] text-zinc-500">
                  Select leftover unpaid balances or overpayment credits to carry forward
                </p>
              </div>
              {rolloverCandidates.length > 0 && (
                <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600 tabular-money">
                  {selectedRolloverIds.length}/{rolloverCandidates.length}
                </span>
              )}
            </div>

            {rolloverCandidates.length === 0 ? (
              <p className="rounded-lg bg-zinc-50 px-3 py-2.5 text-xs text-zinc-500">
                All housemates in {sourceCycle.label} have RM 0.00 remaining (or were already
                carried forward).
              </p>
            ) : (
              <>
                <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
                  {rolloverCandidates.map((cand) => {
                    const checked = Boolean(selectedTenantIds[cand.tenantId]);
                    const isArrears = cand.kind === 'ARREARS';
                    return (
                      <li key={cand.tenantId}>
                        <label className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 hover:bg-zinc-50">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleCandidate(cand.tenantId)}
                              className="h-4 w-4 rounded border-zinc-300 accent-zinc-900"
                            />
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-zinc-900">
                                {cand.tenantName}
                              </p>
                              <p className="truncate text-[11px] text-zinc-500">
                                {cand.suggestedLabel}
                              </p>
                            </div>
                          </div>

                          <span
                            className={`shrink-0 rounded-md px-2 py-0.5 text-xs font-semibold tabular-money ${
                              isArrears
                                ? 'bg-amber-50 text-amber-700'
                                : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            <MoneyText sen={cand.balanceSen} signed />{' '}
                            <span className="font-normal">
                              {isArrears ? 'unpaid' : 'credit'}
                            </span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>

                <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs text-zinc-600">
                  <input
                    type="checkbox"
                    checked={lockSourceStatements}
                    onChange={(e) => setLockSourceStatements(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-900"
                  />
                  <span>
                    Mark selected balances as Carried Forward in {sourceCycle.label} (prevents
                    double-counting)
                  </span>
                </label>
              </>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-zinc-100 pt-4">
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
            disabled={submitting || (mode === 'create' && cycleAlreadyExists)}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : mode === 'create' ? (
              <CalendarPlus className="h-4 w-4" />
            ) : (
              <ArrowRight className="h-4 w-4" />
            )}
            <span>
              {submitting
                ? 'Creating...'
                : mode === 'create'
                  ? 'Create Month'
                  : 'Apply Carry-Over'}
            </span>
          </button>
        </div>
      </form>
    </ModalSheet>
  );
}
