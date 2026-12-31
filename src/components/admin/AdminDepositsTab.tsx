import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Plus,
  Save,
  Sparkles,
  Trash2,
  UserPlus,
  Vault,
} from 'lucide-react';
import { computeDepositRedistribution } from '../../../shared/calculator';
import { formatCompactRm, formatRm } from '../../../shared/money';
import type {
  BillingCycle,
  DepositTransaction,
  DepositTransactionType,
  HouseSettings,
  MoveInFeeTemplateItem,
  Sen,
  Tenant,
} from '../../../shared/types';
import {
  applyMoveInPackage,
  recordDepositBuyIn,
  recordDepositTransaction,
  updateHouseSettings,
} from '../../lib/api';
import { ModalSheet } from '../shared/ModalSheet';
import { MoneyText } from '../shared/MoneyText';
import {
  extractErrorMessage,
  formatDateTime,
  parseRmInputToSen,
  senToEditableRm,
  sortTenants,
} from './adminUtils';

export interface AdminDepositsTabProps {
  tenants: Tenant[];
  depositTransactions: DepositTransaction[];
  settings: HouseSettings | null;
  activeCycle: BillingCycle | null;
  allCycles: BillingCycle[];
  onSettingsUpdated?: (updated: HouseSettings) => void;
}

interface EditableMoveInItem {
  id: string;
  label: string;
  amountRm: string;
  creditsDeposit: boolean;
  enabled: boolean;
}

const DEPOSIT_TYPE_OPTIONS: Array<{
  type: DepositTransactionType;
  label: string;
  direction: 'plus' | 'minus' | 'either';
}> = [
  { type: 'MOVE_IN', label: 'Move-In Deposit (+)', direction: 'plus' },
  { type: 'TOP_UP', label: 'Top-Up (+)', direction: 'plus' },
  { type: 'DEDUCTION', label: 'Deduction (-)', direction: 'minus' },
  { type: 'REFUND', label: 'Refund (-)', direction: 'minus' },
  { type: 'ADJUSTMENT', label: 'Adjustment (+/-)', direction: 'either' },
];

export function AdminDepositsTab({
  tenants,
  depositTransactions,
  settings,
  activeCycle,
  allCycles,
  onSettingsUpdated,
}: AdminDepositsTabProps) {
  const sortedTenants = useMemo(() => sortTenants(tenants), [tenants]);
  const activeTenants = useMemo(
    () => sortedTenants.filter((t) => t.status === 'active'),
    [sortedTenants],
  );
  const tenantsById = useMemo(() => {
    const map: Record<string, Tenant> = {};
    for (const t of tenants) map[t.id] = t;
    return map;
  }, [tenants]);

  const depositHolders = useMemo(
    () => sortedTenants.filter((t) => t.status === 'active' || t.depositBalanceSen !== 0),
    [sortedTenants],
  );

  const totalPoolSen = useMemo<Sen>(
    () => depositHolders.reduce((sum, t) => sum + t.depositBalanceSen, 0),
    [depositHolders],
  );

  const [toast, setToast] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  // ---- Deposit Transaction Modal State ----
  const [txModalOpen, setTxModalOpen] = useState(false);
  const [txTenantId, setTxTenantId] = useState('');
  const [txType, setTxType] = useState<DepositTransactionType>('TOP_UP');
  const [txAmountRm, setTxAmountRm] = useState('');
  const [txLabel, setTxLabel] = useState('');
  const [txNote, setTxNote] = useState('');
  const [savingTx, setSavingTx] = useState(false);
  const [txError, setTxError] = useState<string | null>(null);

  // ---- Move-In Fee Template Editor State ----
  const [templateRows, setTemplateRows] = useState<EditableMoveInItem[]>([]);
  const [savingTemplate, setSavingTemplate] = useState(false);

  // ---- Apply Move-In Package Modal State ----
  const [applyModalOpen, setApplyModalOpen] = useState(false);
  const [applyTenantId, setApplyTenantId] = useState('');
  const [applyCycleId, setApplyCycleId] = useState('');
  const [applySelectedIds, setApplySelectedIds] = useState<Record<string, boolean>>({});
  const [applyingPkg, setApplyingPkg] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  // ---- Audit Log Tenant Filter ----
  const [logTenantFilter, setLogTenantFilter] = useState<string>('ALL');

  // ---- Split New Tenant Deposit Modal State ----
  const [buyInOpen, setBuyInOpen] = useState(false);
  const [buyInPayerId, setBuyInPayerId] = useState('');
  const [buyInAmountRm, setBuyInAmountRm] = useState('1050.00');
  const [buyInRecipientIds, setBuyInRecipientIds] = useState<string[]>([]);
  const [buyInApplyBillCredit, setBuyInApplyBillCredit] = useState(false);
  const [buyInNote, setBuyInNote] = useState('');
  const [savingBuyIn, setSavingBuyIn] = useState(false);
  const [buyInError, setBuyInError] = useState<string | null>(null);

  const payoutByTenantId = useMemo(() => {
    const map: Record<string, { totalCreditSen: Sen; latest: DepositTransaction }> = {};
    const sorted = [...depositTransactions].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
    for (const tx of sorted) {
      if (tx.payoutCreditSen && tx.payoutCreditSen > 0) {
        if (!map[tx.tenantId]) {
          map[tx.tenantId] = { totalCreditSen: tx.payoutCreditSen, latest: tx };
        } else {
          map[tx.tenantId].totalCreditSen += tx.payoutCreditSen;
        }
      }
    }
    return map;
  }, [depositTransactions]);

  const openBuyInModal = () => {
    const defaultPayer =
      activeTenants.find((t) => t.depositBalanceSen === 0) ?? activeTenants[0] ?? null;
    const payerId = defaultPayer?.id ?? '';
    setBuyInPayerId(payerId);
    const defaultAmountItem = (settings?.moveInFeeTemplate ?? []).find(
      (i) => i.enabled && i.creditsDeposit,
    );
    setBuyInAmountRm(defaultAmountItem ? senToEditableRm(defaultAmountItem.amountSen) : '1050.00');
    setBuyInRecipientIds(
      activeTenants
        .filter((t) => t.id !== payerId && t.depositBalanceSen > 0)
        .map((t) => t.id),
    );
    setBuyInApplyBillCredit(false);
    setBuyInNote('');
    setBuyInError(null);
    setBuyInOpen(true);
  };

  const handleBuyInPayerChange = (nextPayerId: string) => {
    setBuyInPayerId(nextPayerId);
    setBuyInRecipientIds(
      activeTenants
        .filter((t) => t.id !== nextPayerId && t.depositBalanceSen > 0)
        .map((t) => t.id),
    );
  };

  const buyInAmountSen = useMemo(() => parseRmInputToSen(buyInAmountRm, false), [buyInAmountRm]);

  const buyInPreview = useMemo(() => {
    if (!buyInPayerId || !buyInAmountSen || buyInAmountSen <= 0 || buyInRecipientIds.length === 0) {
      return null;
    }
    const validIds = buyInRecipientIds.filter((id) => id !== buyInPayerId && tenantsById[id]);
    if (validIds.length === 0) return null;
    const shares = computeDepositRedistribution(buyInAmountSen, validIds);
    const payer = tenantsById[buyInPayerId];
    return {
      payerName: payer?.name ?? 'New tenant',
      payerBefore: payer?.depositBalanceSen ?? 0,
      payerAfter: (payer?.depositBalanceSen ?? 0) + buyInAmountSen,
      rows: validIds.map((id) => {
        const t = tenantsById[id];
        const shareSen = shares[id] ?? 0;
        return {
          tenant: t,
          beforeSen: t.depositBalanceSen,
          shareSen,
          afterSen: t.depositBalanceSen - shareSen,
        };
      }),
      firstShareSen: shares[validIds[0]] ?? 0,
    };
  }, [buyInPayerId, buyInAmountSen, buyInRecipientIds, tenantsById]);

  const handleSaveBuyIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setBuyInError(null);
    if (!buyInPayerId) {
      setBuyInError('Select the new tenant who paid the deposit.');
      return;
    }
    if (!buyInAmountSen || buyInAmountSen <= 0) {
      setBuyInError('Enter a valid deposit amount greater than RM 0.00.');
      return;
    }
    const recipients = buyInRecipientIds.filter((id) => id !== buyInPayerId);
    if (recipients.length === 0) {
      setBuyInError('Select at least one existing deposit holder to split with.');
      return;
    }

    setSavingBuyIn(true);
    try {
      await recordDepositBuyIn({
        payerTenantId: buyInPayerId,
        amountSen: buyInAmountSen,
        recipientTenantIds: recipients,
        cycleId: activeCycle?.id ?? null,
        applyBillCreditToRecipients: buyInApplyBillCredit && Boolean(activeCycle),
        note: buyInNote.trim() || undefined,
      });
      setBuyInOpen(false);
      setToast(
        `Split ${formatRm(buyInAmountSen)} deposit from ${tenantsById[buyInPayerId]?.name ?? 'new tenant'} across ${recipients.length} existing holder(s).`,
      );
    } catch (err) {
      setBuyInError(extractErrorMessage(err, 'Failed to split deposit.'));
    } finally {
      setSavingBuyIn(false);
    }
  };

  useEffect(() => {
    if (!settings?.moveInFeeTemplate) return;
    setTemplateRows(
      settings.moveInFeeTemplate.map((item) => ({
        id: item.id,
        label: item.label,
        amountRm: senToEditableRm(item.amountSen),
        creditsDeposit: item.creditsDeposit,
        enabled: item.enabled,
      })),
    );
  }, [settings?.moveInFeeTemplate]);

  // ============================================================================
  // Deposit Transaction Modal Handlers
  // ============================================================================
  const openTxModal = (tenantId?: string, defaultType: DepositTransactionType = 'TOP_UP') => {
    setTxTenantId(tenantId || activeTenants[0]?.id || sortedTenants[0]?.id || '');
    setTxType(defaultType);
    setTxAmountRm('');
    setTxLabel('');
    setTxNote('');
    setTxError(null);
    setTxModalOpen(true);
  };

  const computedTxDeltaSen = useMemo<Sen | null>(() => {
    const raw = parseRmInputToSen(txAmountRm, txType === 'ADJUSTMENT');
    if (raw === null || raw === 0) return null;
    if (txType === 'MOVE_IN' || txType === 'TOP_UP') return Math.abs(raw);
    if (txType === 'DEDUCTION' || txType === 'REFUND') return -Math.abs(raw);
    return raw;
  }, [txAmountRm, txType]);

  const handleSaveDepositTx = async (e: React.FormEvent) => {
    e.preventDefault();
    setTxError(null);
    if (!txTenantId) {
      setTxError('Select a housemate.');
      return;
    }
    if (computedTxDeltaSen === null || computedTxDeltaSen === 0) {
      setTxError('Enter a non-zero RM amount.');
      return;
    }
    const labelToSave =
      txLabel.trim() ||
      DEPOSIT_TYPE_OPTIONS.find((o) => o.type === txType)?.label.replace(/\s*\([^)]*\)$/, '') ||
      'Deposit entry';

    setSavingTx(true);
    try {
      await recordDepositTransaction({
        tenantId: txTenantId,
        type: txType,
        amountSen: computedTxDeltaSen,
        label: labelToSave,
        note: txNote.trim() || undefined,
        cycleId: activeCycle?.id ?? null,
      });
      setTxModalOpen(false);
      setToast(
        `Recorded ${formatRm(computedTxDeltaSen)} deposit entry for ${tenantsById[txTenantId]?.name ?? 'tenant'}.`,
      );
    } catch (err) {
      setTxError(extractErrorMessage(err, 'Failed to save deposit transaction.'));
    } finally {
      setSavingTx(false);
    }
  };

  // ============================================================================
  // Move-In Fee Template Editor Handlers
  // ============================================================================
  const addTemplateRow = () => {
    setTemplateRows((prev) => [
      ...prev,
      {
        id: `item-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        label: '',
        amountRm: '',
        creditsDeposit: false,
        enabled: true,
      },
    ]);
  };

  const updateTemplateRow = (id: string, patch: Partial<EditableMoveInItem>) => {
    setTemplateRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removeTemplateRow = (id: string) => {
    setTemplateRows((prev) => prev.filter((r) => r.id !== id));
  };

  const handleSaveTemplate = async () => {
    setPageError(null);
    const items: MoveInFeeTemplateItem[] = [];
    for (const row of templateRows) {
      if (!row.label.trim()) {
        setPageError('Every move-in package item needs a label.');
        return;
      }
      const sen = parseRmInputToSen(row.amountRm, false);
      if (sen === null || sen < 0) {
        setPageError(`Invalid RM amount for "${row.label}".`);
        return;
      }
      items.push({
        id: row.id,
        label: row.label.trim(),
        amountSen: sen,
        creditsDeposit: row.creditsDeposit,
        enabled: row.enabled,
      });
    }

    setSavingTemplate(true);
    try {
      const updated = await updateHouseSettings({ moveInFeeTemplate: items });
      onSettingsUpdated?.(updated);
      setToast('Saved New Tenant Move-In Package rates.');
    } catch (err) {
      setPageError(extractErrorMessage(err, 'Failed to save move-in package rates.'));
    } finally {
      setSavingTemplate(false);
    }
  };

  // ============================================================================
  // Apply Move-In Package to Tenant Modal Handlers
  // ============================================================================
  const openApplyPkgModal = () => {
    setApplyTenantId(activeTenants[0]?.id || '');
    setApplyCycleId(activeCycle?.id || allCycles[0]?.id || '');
    const selected: Record<string, boolean> = {};
    for (const item of settings?.moveInFeeTemplate ?? []) {
      selected[item.id] = item.enabled;
    }
    setApplySelectedIds(selected);
    setApplyError(null);
    setApplyModalOpen(true);
  };

  const handleApplyMoveInPkg = async (e: React.FormEvent) => {
    e.preventDefault();
    setApplyError(null);
    if (!applyTenantId || !applyCycleId) {
      setApplyError('Select both a tenant and a billing month.');
      return;
    }

    const chosenItems = (settings?.moveInFeeTemplate ?? [])
      .filter((item) => Boolean(applySelectedIds[item.id]))
      .map((item) => ({
        label: item.label,
        amountSen: item.amountSen,
        creditsDeposit: item.creditsDeposit,
      }));

    if (chosenItems.length === 0) {
      setApplyError('Select at least one move-in fee item to bill.');
      return;
    }

    setApplyingPkg(true);
    try {
      await applyMoveInPackage({
        cycleId: applyCycleId,
        tenantId: applyTenantId,
        items: chosenItems,
      });
      setApplyModalOpen(false);
      setToast(
        `Applied ${chosenItems.length} move-in fee item(s) to ${tenantsById[applyTenantId]?.name ?? 'tenant'}.`,
      );
    } catch (err) {
      setApplyError(extractErrorMessage(err, 'Failed to apply move-in package.'));
    } finally {
      setApplyingPkg(false);
    }
  };

  const filteredLogs = useMemo(() => {
    if (logTenantFilter === 'ALL') return depositTransactions;
    return depositTransactions.filter((tx) => tx.tenantId === logTenantFilter);
  }, [depositTransactions, logTenantFilter]);

  const txTenantCurrentBalance = txTenantId
    ? tenantsById[txTenantId]?.depositBalanceSen ?? 0
    : 0;

  return (
    <div className="space-y-6">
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

      {pageError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-800"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{pageError}</span>
          </div>
          <button type="button" onClick={() => setPageError(null)} className="hover:underline">
            Dismiss
          </button>
        </div>
      )}

      {/* House Deposit Pool Hero + Per-Tenant Deposit Cards */}
      <section className="rounded-xl border border-zinc-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-4 py-4 sm:px-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-zinc-100 text-zinc-800">
              <Vault className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-zinc-500">House Deposit Pool</p>
              <p className="text-2xl font-semibold tracking-tight text-zinc-900 tabular-money">
                <MoneyText sen={totalPoolSen} />
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openBuyInModal}
              disabled={activeTenants.length < 2}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-md border border-[#1F6F5C] bg-[#ECFDF5] px-3 text-xs font-medium text-[#14532D] hover:bg-[#DCFCE7] disabled:opacity-50"
            >
              <UserPlus className="h-3.5 w-3.5" />
              <span>Split New Tenant Deposit</span>
            </button>
            <button
              type="button"
              onClick={() => openTxModal()}
              disabled={sortedTenants.length === 0}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-md bg-[#111111] px-3.5 text-xs font-medium text-white hover:bg-[#27272A] disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add / Deduct / Refund</span>
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          {depositHolders.length === 0 ? (
            <p className="text-center text-xs text-zinc-500 py-4">
              Add housemates to start tracking held deposits.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {depositHolders.map((tenant) => {
                const payout = payoutByTenantId[tenant.id];
                return (
                <div
                  key={tenant.id}
                  className="flex flex-col justify-between rounded-lg border border-[#E8E8E8] bg-[#F9FAFB]/70 p-3.5"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-[#111111]">{tenant.name}</p>
                        <p className="text-[11px] text-[#5F6368]">
                          {tenant.isHouseLead
                            ? 'Admin'
                            : tenant.status === 'moved_out'
                              ? 'Moved out'
                              : tenant.roomLabel || 'Active tenant'}
                        </p>
                      </div>
                      <span className="text-base font-semibold text-[#111111] tabular-money">
                        <MoneyText sen={tenant.depositBalanceSen} />
                      </span>
                    </div>
                    {payout && (
                      <p className="mt-1.5 text-xs font-medium text-[#1F6F5C] tabular-money">
                        Gets +<MoneyText sen={payout.totalCreditSen} />
                        {payout.latest.sourceDepositTotalSen && payout.latest.splitCount
                          ? ` (${formatCompactRm(payout.latest.sourceDepositTotalSen)} ÷ ${payout.latest.splitCount}${payout.latest.sourceTenantName ? ` from ${payout.latest.sourceTenantName}` : ''})`
                          : ''}
                      </p>
                    )}
                  </div>

                  <div className="mt-3 flex items-center gap-1.5 border-t border-zinc-200/70 pt-2.5">
                    <button
                      type="button"
                      onClick={() => openTxModal(tenant.id, 'TOP_UP')}
                      className="min-h-[32px] flex-1 rounded-lg border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                    >
                      + Add
                    </button>
                    <button
                      type="button"
                      onClick={() => openTxModal(tenant.id, 'DEDUCTION')}
                      className="min-h-[32px] flex-1 rounded-lg border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                    >
                      - Deduct
                    </button>
                    <button
                      type="button"
                      onClick={() => openTxModal(tenant.id, 'REFUND')}
                      className="min-h-[32px] flex-1 rounded-md border border-[#E8E8E8] bg-white px-2 text-xs font-medium text-[#111111] hover:bg-[#F4F5F6]"
                    >
                      Refund
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* New Tenant Move-In Package ("If new tenant nak masuk") */}
      <section className="rounded-xl border border-zinc-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-100 text-zinc-700">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-900">
                New Tenant Move-In Package
              </h2>
              <p className="text-xs text-zinc-500">
                Standard onboarding charges shown publicly and billable in 1 click when a new
                housemate joins
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={openApplyPkgModal}
            disabled={activeTenants.length === 0 || !activeCycle}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-zinc-900 bg-zinc-900 px-3 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            <UserPlus className="h-3.5 w-3.5" />
            <span>Apply Move-In Package to Tenant</span>
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-3">
          {templateRows.length === 0 ? (
            <p className="text-xs text-zinc-500">No move-in items configured yet.</p>
          ) : (
            <div className="space-y-2">
              {templateRows.map((row) => (
                <div
                  key={row.id}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50/40 p-2.5"
                >
                  <input
                    type="checkbox"
                    checked={row.enabled}
                    onChange={(e) => updateTemplateRow(row.id, { enabled: e.target.checked })}
                    aria-label={`Enable ${row.label}`}
                    className="h-4 w-4 rounded border-zinc-300 accent-zinc-900"
                  />

                  <input
                    type="text"
                    value={row.label}
                    onChange={(e) => updateTemplateRow(row.id, { label: e.target.value })}
                    placeholder="Item label (e.g. TA FEE)"
                    className="min-h-[38px] min-w-[140px] flex-1 rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                  />

                  <div className="relative w-32 shrink-0">
                    <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-zinc-400">
                      RM
                    </span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={row.amountRm}
                      onChange={(e) => updateTemplateRow(row.id, { amountRm: e.target.value })}
                      placeholder="0.00"
                      className="min-h-[38px] w-full rounded-lg border border-zinc-200 bg-white pl-8 pr-2.5 text-right text-sm font-medium tabular-money focus:border-zinc-900 focus:outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      updateTemplateRow(row.id, { creditsDeposit: !row.creditsDeposit })
                    }
                    className={`min-h-[38px] rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                      row.creditsDeposit
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                        : 'border-zinc-200 bg-white text-zinc-500 hover:text-zinc-800'
                    }`}
                    title="Toggle whether paying this item credits the tenant's Deposit Counter"
                  >
                    {row.creditsDeposit ? 'Credits Deposit' : 'Fee Only'}
                  </button>

                  <button
                    type="button"
                    onClick={() => removeTemplateRow(row.id)}
                    aria-label={`Remove ${row.label}`}
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <button
              type="button"
              onClick={addTemplateRow}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Item
            </button>

            <button
              type="button"
              onClick={handleSaveTemplate}
              disabled={savingTemplate}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-zinc-900 px-4 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
            >
              {savingTemplate ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>{savingTemplate ? 'Saving...' : 'Save Move-In Rates'}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Deposit Audit Log */}
      <section className="rounded-xl border border-zinc-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 px-4 py-3.5 sm:px-5">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900">Deposit Audit Log</h2>
            <p className="text-xs text-zinc-500">
              Complete history of deposit inflows, deductions, and refunds
            </p>
          </div>
          <select
            aria-label="Filter deposit log by tenant"
            value={logTenantFilter}
            onChange={(e) => setLogTenantFilter(e.target.value)}
            className="min-h-[36px] rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 focus:border-zinc-900 focus:outline-none"
          >
            <option value="ALL">All housemates ({depositTransactions.length})</option>
            {sortedTenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>

        {filteredLogs.length === 0 ? (
          <p className="px-5 py-8 text-center text-xs text-zinc-500">
            No deposit transactions recorded yet.
          </p>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {filteredLogs.map((tx) => (
              <li
                key={tx.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-[#111111]">
                      {tenantsById[tx.tenantId]?.name ?? 'Housemate'}
                    </span>
                    <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#374151]">
                      {tx.type.replace(/_/g, ' ')}
                    </span>
                    <span className="text-xs text-[#5F6368]">{tx.label}</span>
                  </div>
                  {tx.payoutCreditSen && tx.payoutCreditSen > 0 && (
                    <p className="mt-0.5 text-xs font-medium text-[#1F6F5C] tabular-money">
                      Gets +<MoneyText sen={tx.payoutCreditSen} />
                      {tx.sourceDepositTotalSen && tx.splitCount
                        ? ` (${formatCompactRm(tx.sourceDepositTotalSen)} ÷ ${tx.splitCount}${tx.sourceTenantName ? ` from ${tx.sourceTenantName}` : ''})`
                        : ''}
                    </p>
                  )}
                  <p className="mt-0.5 text-[11px] text-zinc-400">
                    {formatDateTime(tx.createdAt)}
                    {tx.note ? ` · ${tx.note}` : ''}
                  </p>
                </div>

                <span
                  className={`shrink-0 text-sm font-semibold tabular-money ${
                    tx.amountSen >= 0 ? 'text-emerald-700' : 'text-rose-700'
                  }`}
                >
                  <MoneyText sen={tx.amountSen} signed />
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Modal: Record Deposit Entry */}
      <ModalSheet
        open={txModalOpen}
        onClose={() => setTxModalOpen(false)}
        title="Record Deposit Transaction"
        subtitle="Add, deduct, or refund a housemate's held deposit."
        maxWidthClass="sm:max-w-md"
      >
        <form onSubmit={handleSaveDepositTx} className="space-y-4">
          {txError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{txError}</span>
            </div>
          )}

          <div>
            <label htmlFor="dep-tenant" className="block text-xs font-medium text-zinc-700">
              Housemate
            </label>
            <select
              id="dep-tenant"
              value={txTenantId}
              onChange={(e) => setTxTenantId(e.target.value)}
              className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
            >
              {sortedTenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} (Held: {formatRm(t.depositBalanceSen)})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="dep-type" className="block text-xs font-medium text-zinc-700">
              Transaction Type
            </label>
            <select
              id="dep-type"
              value={txType}
              onChange={(e) => setTxType(e.target.value as DepositTransactionType)}
              className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
            >
              {DEPOSIT_TYPE_OPTIONS.map((opt) => (
                <option key={opt.type} value={opt.type}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="dep-amount" className="block text-xs font-medium text-zinc-700">
              Amount (RM)
            </label>
            <div className="relative mt-1.5">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-zinc-400">
                RM
              </span>
              <input
                id="dep-amount"
                type="text"
                inputMode="decimal"
                value={txAmountRm}
                onChange={(e) => setTxAmountRm(e.target.value)}
                placeholder="1400.00"
                required
                className="min-h-[42px] w-full rounded-xl border border-zinc-200 pl-9 pr-3 text-sm font-medium tabular-money focus:border-zinc-900 focus:outline-none"
              />
            </div>
            {computedTxDeltaSen !== null && (
              <p className="mt-1.5 text-xs text-zinc-600 tabular-money">
                New held deposit:{' '}
                <strong className="text-zinc-900">
                  {formatRm(txTenantCurrentBalance + computedTxDeltaSen)}
                </strong>
              </p>
            )}
          </div>

          <div>
            <label htmlFor="dep-label" className="block text-xs font-medium text-zinc-700">
              Description
            </label>
            <input
              id="dep-label"
              type="text"
              value={txLabel}
              onChange={(e) => setTxLabel(e.target.value)}
              placeholder="e.g. Initial house deposit"
              className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="dep-note" className="block text-xs font-medium text-zinc-700">
              Note (Optional)
            </label>
            <input
              id="dep-note"
              type="text"
              value={txNote}
              onChange={(e) => setTxNote(e.target.value)}
              placeholder="Reference or remarks"
              className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-zinc-100 pt-3">
            <button
              type="button"
              onClick={() => setTxModalOpen(false)}
              className="min-h-[42px] rounded-xl border border-zinc-200 px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingTx}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
            >
              {savingTx && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{savingTx ? 'Saving...' : 'Save Deposit Entry'}</span>
            </button>
          </div>
        </form>
      </ModalSheet>

      {/* Modal: Apply Move-In Package to Tenant */}
      <ModalSheet
        open={applyModalOpen}
        onClose={() => setApplyModalOpen(false)}
        title="Apply Move-In Package"
        subtitle="Adds the selected onboarding items to the tenant's monthly bill."
        maxWidthClass="sm:max-w-md"
      >
        <form onSubmit={handleApplyMoveInPkg} className="space-y-4">
          {applyError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{applyError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="pkg-tenant" className="block text-xs font-medium text-zinc-700">
                Tenant
              </label>
              <select
                id="pkg-tenant"
                value={applyTenantId}
                onChange={(e) => setApplyTenantId(e.target.value)}
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              >
                {activeTenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pkg-cycle" className="block text-xs font-medium text-zinc-700">
                Billing Month
              </label>
              <select
                id="pkg-cycle"
                value={applyCycleId}
                onChange={(e) => setApplyCycleId(e.target.value)}
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              >
                {allCycles.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200">
            {(settings?.moveInFeeTemplate ?? []).map((item) => (
              <label
                key={item.id}
                className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-xs hover:bg-zinc-50"
              >
                <span className="flex items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={Boolean(applySelectedIds[item.id])}
                    onChange={(e) =>
                      setApplySelectedIds((prev) => ({ ...prev, [item.id]: e.target.checked }))
                    }
                    className="h-4 w-4 rounded border-zinc-300 accent-zinc-900"
                  />
                  <span className="font-medium text-zinc-900">{item.label}</span>
                  {item.creditsDeposit && (
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                      Credits Deposit
                    </span>
                  )}
                </span>
                <span className="font-semibold text-zinc-900 tabular-money">
                  <MoneyText sen={item.amountSen} />
                </span>
              </label>
            ))}
          </div>

          <div className="flex justify-end gap-2 border-t border-zinc-100 pt-3">
            <button
              type="button"
              onClick={() => setApplyModalOpen(false)}
              className="min-h-[42px] rounded-xl border border-zinc-200 px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={applyingPkg}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-md bg-[#111111] px-4 text-sm font-medium text-white hover:bg-[#27272A] disabled:opacity-50"
            >
              {applyingPkg && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{applyingPkg ? 'Applying...' : 'Add to Monthly Bill'}</span>
            </button>
          </div>
        </form>
      </ModalSheet>

      {/* Modal: Split New Tenant Deposit Among Existing Holders */}
      <ModalSheet
        open={buyInOpen}
        onClose={() => setBuyInOpen(false)}
        title="Split New Tenant Deposit"
        subtitle="Credit a new housemate's deposit and divide it equally among existing deposit holders."
        maxWidthClass="sm:max-w-lg"
      >
        <form onSubmit={handleSaveBuyIn} className="space-y-4">
          {buyInError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-[#FECACA] bg-[#FEE2E2] px-3 py-2 text-xs text-[#991B1B]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{buyInError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="buyin-payer" className="block text-xs font-medium text-[#111111]">
                New Tenant Who Paid
              </label>
              <select
                id="buyin-payer"
                value={buyInPayerId}
                onChange={(e) => handleBuyInPayerChange(e.target.value)}
                className="mt-1.5 min-h-[40px] w-full rounded-md border border-[#D1D5DB] bg-white px-3 text-sm text-[#111111] focus:border-[#1F6F5C] focus:outline-none"
              >
                {activeTenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} (Held: {formatRm(t.depositBalanceSen)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="buyin-amount" className="block text-xs font-medium text-[#111111]">
                Deposit Paid (RM)
              </label>
              <div className="relative mt-1.5">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-[#5F6368]">
                  RM
                </span>
                <input
                  id="buyin-amount"
                  type="text"
                  inputMode="decimal"
                  value={buyInAmountRm}
                  onChange={(e) => setBuyInAmountRm(e.target.value)}
                  placeholder="1050.00"
                  required
                  className="min-h-[40px] w-full rounded-md border border-[#D1D5DB] pl-9 pr-3 text-sm font-medium tabular-money focus:border-[#1F6F5C] focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div>
            <p className="text-xs font-medium text-[#111111]">
              Split Equally Among Existing Deposit Holders
            </p>
            <div className="mt-2 divide-y divide-[#F1F2F3] rounded-md border border-[#E8E8E8]">
              {activeTenants
                .filter((t) => t.id !== buyInPayerId)
                .map((t) => {
                  const checked = buyInRecipientIds.includes(t.id);
                  return (
                    <label
                      key={t.id}
                      className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-xs hover:bg-[#F9FAFB]"
                    >
                      <span className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setBuyInRecipientIds((prev) =>
                              prev.includes(t.id)
                                ? prev.filter((id) => id !== t.id)
                                : [...prev, t.id],
                            )
                          }
                          className="h-4 w-4 rounded accent-[#1F6F5C]"
                        />
                        <span className="font-medium text-[#111111]">{t.name}</span>
                        {t.isHouseLead && (
                          <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[11px] font-medium text-[#374151]">
                            Admin
                          </span>
                        )}
                      </span>
                      <span className="text-[#5F6368] tabular-money">
                        Held {formatRm(t.depositBalanceSen)}
                      </span>
                    </label>
                  );
                })}
            </div>
          </div>

          {buyInPreview && (
            <div className="space-y-1.5 rounded-md border border-[#BBF7D0] bg-[#F0FDF4] p-3 text-xs text-[#111111]">
              <div className="flex items-center justify-between gap-2 tabular-money">
                <span className="font-medium">{buyInPreview.payerName} (new)</span>
                <span>
                  {formatRm(buyInPreview.payerBefore)} →{' '}
                  <strong>{formatRm(buyInPreview.payerAfter)}</strong>
                </span>
              </div>
              {buyInPreview.rows.map((row) => (
                <div
                  key={row.tenant.id}
                  className="flex items-center justify-between gap-2 tabular-money"
                >
                  <span className="font-medium">{row.tenant.name}</span>
                  <span>
                    {formatRm(row.beforeSen)} → <strong>{formatRm(row.afterSen)}</strong>{' '}
                    <span className="font-semibold text-[#1F6F5C]">
                      (Gets +{formatCompactRm(row.shareSen)})
                    </span>
                  </span>
                </div>
              ))}
            </div>
          )}

          {activeCycle && buyInPreview && (
            <label className="flex cursor-pointer items-start gap-2.5 text-xs text-[#111111]">
              <input
                type="checkbox"
                checked={buyInApplyBillCredit}
                onChange={(e) => setBuyInApplyBillCredit(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-[#1F6F5C]"
              />
              <span>
                Also deduct{' '}
                <strong className="tabular-money">
                  {formatCompactRm(buyInPreview.firstShareSen)}
                </strong>{' '}
                credit from their {activeCycle.label} bill
              </span>
            </label>
          )}

          <div>
            <label htmlFor="buyin-note" className="block text-xs font-medium text-[#111111]">
              Note (Optional)
            </label>
            <input
              id="buyin-note"
              type="text"
              value={buyInNote}
              onChange={(e) => setBuyInNote(e.target.value)}
              placeholder="e.g. Deposit split when Albar moved in"
              className="mt-1.5 min-h-[40px] w-full rounded-md border border-[#D1D5DB] px-3 text-sm text-[#111111] focus:border-[#1F6F5C] focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-[#E8E8E8] pt-3">
            <button
              type="button"
              onClick={() => setBuyInOpen(false)}
              className="min-h-[40px] rounded-md border border-[#D1D5DB] px-4 text-sm font-medium text-[#111111] hover:bg-[#F4F5F6]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingBuyIn || !buyInPreview}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-md bg-[#111111] px-4 text-sm font-medium text-white hover:bg-[#27272A] disabled:opacity-50"
            >
              {savingBuyIn && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{savingBuyIn ? 'Splitting...' : 'Confirm Deposit Split'}</span>
            </button>
          </div>
        </form>
      </ModalSheet>
    </div>
  );
}
