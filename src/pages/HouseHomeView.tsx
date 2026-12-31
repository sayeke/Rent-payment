import { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Home,
  KeyRound,
  QrCode,
  Shield,
  Sparkles,
  Vault,
} from 'lucide-react';
import { computeCycleOverview } from '../../shared/calculator';
import type { BillItem, CycleId, Sen, TenantStatement } from '../../shared/types';
import type { HouseDataState } from '../lib/useHouseData';
import { StatusPill } from '../components/shared/StatusPill';
import { MoneyText } from '../components/shared/MoneyText';
import { FileViewerModal } from '../components/shared/FileViewerModal';
import { ModalSheet } from '../components/shared/ModalSheet';
import {
  formatShortDate,
  getDefaultCycleId,
  sortCyclesDesc,
  sortTenants,
} from '../components/admin/adminUtils';

export interface HouseHomeViewProps {
  data: HouseDataState;
  onNavigate: (path: string) => void;
}

interface ActiveBillProof {
  fileId: string;
  fileName?: string | null;
  mimeType?: string | null;
}

export function HouseHomeView({ data, onNavigate }: HouseHomeViewProps) {
  const sortedCycles = useMemo(() => sortCyclesDesc(data.cycles), [data.cycles]);
  const [selectedCycleId, setSelectedCycleId] = useState<CycleId | null>(null);
  const [expandedTenants, setExpandedTenants] = useState<Record<string, boolean>>({});
  const [paySheetOpen, setPaySheetOpen] = useState(false);
  const [viewingProof, setViewingProof] = useState<ActiveBillProof | null>(null);

  useEffect(() => {
    if (sortedCycles.length === 0) return;
    if (!selectedCycleId || !sortedCycles.some((c) => c.id === selectedCycleId)) {
      setSelectedCycleId(getDefaultCycleId(sortedCycles));
    }
  }, [sortedCycles, selectedCycleId]);

  const activeCycle = useMemo(
    () => sortedCycles.find((c) => c.id === selectedCycleId) ?? sortedCycles[0] ?? null,
    [sortedCycles, selectedCycleId],
  );

  const carriedForwardTenantIds = useMemo(() => {
    if (!activeCycle) return new Set<string>();
    const ids = new Set<string>();
    for (const tx of data.ledgerTransactions) {
      if (tx.cycleId === activeCycle.id && tx.type === 'CARRYOVER_SETTLED') {
        ids.add(tx.tenantId);
      }
    }
    return ids;
  }, [activeCycle, data.ledgerTransactions]);

  const overview = useMemo(() => {
    if (!activeCycle) return null;
    return computeCycleOverview({
      cycleId: activeCycle.id,
      tenants: data.tenants,
      billItems: data.billItems,
      ledgerTransactions: data.ledgerTransactions,
      submissions: data.submissions,
      roundingMode: activeCycle.roundingMode ?? data.settings?.defaultRoundingMode ?? 'smart',
      carriedForwardTenantIds,
    });
  }, [
    activeCycle,
    data.tenants,
    data.billItems,
    data.ledgerTransactions,
    data.submissions,
    data.settings?.defaultRoundingMode,
    carriedForwardTenantIds,
  ]);

  const tenantsById = useMemo(() => {
    const map: Record<string, (typeof data.tenants)[number]> = {};
    for (const t of data.tenants) {
      map[t.id] = t;
    }
    return map;
  }, [data.tenants]);

  const depositTenants = useMemo(() => {
    return sortTenants(
      data.tenants.filter((t) => t.status === 'active' || t.depositBalanceSen !== 0),
    );
  }, [data.tenants]);

  const totalDepositPoolSen = useMemo<Sen>(
    () => depositTenants.reduce((sum, t) => sum + t.depositBalanceSen, 0),
    [depositTenants],
  );

  const enabledMoveInItems = useMemo(
    () => (data.settings?.moveInFeeTemplate ?? []).filter((item) => item.enabled),
    [data.settings?.moveInFeeTemplate],
  );

  const moveInTotalSen = useMemo<Sen>(
    () => enabledMoveInItems.reduce((sum, item) => sum + item.amountSen, 0),
    [enabledMoveInItems],
  );

  const cycleBillProofs = useMemo<BillItem[]>(() => {
    if (!activeCycle) return [];
    return data.billItems.filter(
      (b) => b.cycleId === activeCycle.id && Boolean(b.billProofFileId),
    );
  }, [activeCycle, data.billItems]);

  const toggleExpand = (tenantId: string) => {
    setExpandedTenants((prev) => ({ ...prev, [tenantId]: !prev[tenantId] }));
  };

  const allExpanded =
    Boolean(overview && overview.statements.length > 0) &&
    overview!.statements.every((s) => Boolean(expandedTenants[s.tenantId]));

  const toggleExpandAll = () => {
    if (!overview) return;
    const nextValue = !allExpanded;
    const nextMap: Record<string, boolean> = {};
    for (const stmt of overview.statements) {
      nextMap[stmt.tenantId] = nextValue;
    }
    setExpandedTenants(nextMap);
  };

  const collectionPct = useMemo(() => {
    if (!overview || overview.collectibleExpectedSen <= 0) return 0;
    return Math.min(
      100,
      Math.max(0, Math.round((overview.collectiblePaidSen / overview.collectibleExpectedSen) * 100)),
    );
  }, [overview]);

  const isInitialLoading = data.loading && !data.settings && data.cycles.length === 0;

  return (
    <div className="min-h-dvh bg-[#FAFAFA]">
      {/* Minimalistic Sticky Header */}
      <header className="sticky top-0 z-30 border-b border-zinc-200 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-900">
              <Home className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold tracking-tight text-zinc-900 sm:text-base">
                {data.settings?.houseName || 'House Ledger'}
              </h1>
              {activeCycle && (
                <p className="text-xs text-zinc-500">
                  Due {formatShortDate(activeCycle.dueDate)}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {sortedCycles.length > 0 && (
              <div className="relative">
                <select
                  aria-label="Select billing month"
                  value={activeCycle?.id ?? ''}
                  onChange={(e) => setSelectedCycleId(e.target.value)}
                  className="min-h-[40px] appearance-none rounded-lg border border-zinc-200 bg-white py-1.5 pl-3 pr-8 text-xs font-medium text-zinc-900 transition-colors hover:border-zinc-300 focus:border-zinc-900 focus:outline-none sm:text-sm"
                >
                  {sortedCycles.map((cycle) => (
                    <option key={cycle.id} value={cycle.id}>
                      {cycle.label}
                      {cycle.status === 'closed' ? ' (Closed)' : ''}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              </div>
            )}

            {data.settings && (
              <button
                type="button"
                onClick={() => setPaySheetOpen(true)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-zinc-800 sm:px-3.5 sm:text-sm"
              >
                <QrCode className="h-3.5 w-3.5" />
                <span>How to Pay</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => onNavigate('/admin')}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900 sm:text-sm"
            >
              <Shield className="h-3.5 w-3.5" />
              <span>Admin</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
        {isInitialLoading ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="h-24 animate-pulse rounded-xl border border-zinc-200 bg-white p-4"
                />
              ))}
            </div>
            <div className="h-44 animate-pulse rounded-xl border border-zinc-200 bg-white p-4" />
            <div className="h-44 animate-pulse rounded-xl border border-zinc-200 bg-white p-4" />
          </div>
        ) : (
          <>
            {/* 3 Calm Summary Tiles */}
            <section aria-label="Monthly summary" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-zinc-200 bg-white p-4">
                <p className="text-xs font-medium text-zinc-500">Expected Collectible</p>
                <p className="mt-1.5 text-2xl font-semibold tracking-tight text-zinc-900 tabular-money">
                  <MoneyText sen={overview?.collectibleExpectedSen ?? 0} />
                </p>
                <p className="mt-1 text-xs text-zinc-500">
                  {overview?.totalBillableTenantCount ?? 0} billable housemate
                  {(overview?.totalBillableTenantCount ?? 0) === 1 ? '' : 's'}
                </p>
              </div>

              <div className="rounded-xl border border-zinc-200 bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-zinc-500">Collected</p>
                  <span className="text-xs font-medium text-emerald-700 tabular-money">
                    {collectionPct}%
                  </span>
                </div>
                <p className="mt-1.5 text-2xl font-semibold tracking-tight text-emerald-700 tabular-money">
                  <MoneyText sen={overview?.collectiblePaidSen ?? 0} />
                </p>
                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
                  <div
                    className="h-full rounded-full bg-emerald-600 transition-all duration-300"
                    style={{ width: `${collectionPct}%` }}
                  />
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200 bg-white p-4">
                <p className="text-xs font-medium text-zinc-500">Outstanding</p>
                <p
                  className={`mt-1.5 text-2xl font-semibold tracking-tight tabular-money ${
                    (overview?.totalOutstandingSen ?? 0) > 0
                      ? 'text-zinc-900'
                      : 'text-emerald-700'
                  }`}
                >
                  <MoneyText sen={overview?.totalOutstandingSen ?? 0} />
                </p>
                <p className="mt-1 text-xs text-zinc-500">
                  {overview && overview.pendingReviewCount > 0 ? (
                    <span className="inline-flex items-center gap-1 text-amber-700">
                      <Clock className="h-3 w-3" />
                      {overview.pendingReviewCount} receipt
                      {overview.pendingReviewCount === 1 ? '' : 's'} pending review
                    </span>
                  ) : overview && overview.totalOutstandingSen === 0 ? (
                    'Everyone is settled for this month'
                  ) : (
                    `${overview?.paidTenantCount ?? 0} of ${overview?.totalBillableTenantCount ?? 0} paid in full`
                  )}
                </p>
              </div>
            </section>

            {/* Attached Utility Bill Proofs Quick Bar (if any exist for the month) */}
            {cycleBillProofs.length > 0 && (
              <section className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-3">
                <span className="text-xs font-medium text-zinc-500">Attached utility bills:</span>
                {cycleBillProofs.map((bill) => (
                  <button
                    key={bill.id}
                    type="button"
                    onClick={() =>
                      setViewingProof({
                        fileId: bill.billProofFileId!,
                        fileName: bill.billProofName ?? `${bill.label} bill`,
                        mimeType: bill.billProofMimeType,
                      })
                    }
                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-900"
                  >
                    <FileText className="h-3.5 w-3.5 text-zinc-500" />
                    <span>{bill.label}</span>
                  </button>
                ))}
              </section>
            )}

            {/* Everyone's Monthly Breakdown Cards */}
            <section aria-label="Monthly breakdown by housemate" className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-zinc-900">
                    {activeCycle ? `${activeCycle.label} Breakdown` : 'Monthly Breakdown'}
                  </h2>
                  <p className="text-xs text-zinc-500">
                    Transparent shared split across everyone in the house
                  </p>
                </div>
                {overview && overview.statements.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleExpandAll}
                    className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
                  >
                    {allExpanded ? 'Collapse all' : 'Expand all'}
                  </button>
                )}
              </div>

              {!overview || overview.statements.length === 0 ? (
                <div className="rounded-xl border border-zinc-200 bg-white px-6 py-12 text-center">
                  <p className="text-sm font-medium text-zinc-900">No housemate bills yet</p>
                  <p className="mt-1 text-xs text-zinc-500">
                    Once the house admin adds tenants and monthly bills, everyone&apos;s itemized
                    shares will appear here automatically.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {overview.statements.map((stmt) => (
                    <PublicStatementCard
                      key={stmt.tenantId}
                      statement={stmt}
                      roomLabel={tenantsById[stmt.tenantId]?.roomLabel}
                      expanded={Boolean(expandedTenants[stmt.tenantId])}
                      onToggle={() => toggleExpand(stmt.tenantId)}
                      onViewProof={(proof) => setViewingProof(proof)}
                    />
                  ))}
                </div>
              )}
            </section>

            {/* Deposit Counter & New Tenant Move-In Rates */}
            <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {/* Deposit Counter */}
              <div className="rounded-xl border border-zinc-200 bg-white">
                <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3.5">
                  <div className="flex items-center gap-2">
                    <Vault className="h-4 w-4 text-zinc-500" />
                    <h2 className="text-sm font-semibold text-zinc-900">Deposit Counter</h2>
                  </div>
                  <span className="text-xs font-semibold text-zinc-900 tabular-money">
                    <MoneyText sen={totalDepositPoolSen} />
                  </span>
                </div>

                {depositTenants.length === 0 ? (
                  <p className="px-4 py-6 text-xs text-zinc-500">No deposits recorded yet.</p>
                ) : (
                  <ul className="divide-y divide-zinc-100">
                    {depositTenants.map((tenant) => (
                      <li
                        key={tenant.id}
                        className="flex items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="truncate text-sm font-medium text-zinc-900">
                            {tenant.name}
                          </span>
                          {tenant.isHouseLead && (
                            <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-600">
                              House Lead
                            </span>
                          )}
                          {tenant.status === 'moved_out' && (
                            <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-500">
                              Moved out
                            </span>
                          )}
                        </div>
                        <span className="text-sm font-medium text-zinc-900 tabular-money">
                          <MoneyText sen={tenant.depositBalanceSen} />
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* New Tenant Move-In Rates */}
              <div className="rounded-xl border border-zinc-200 bg-white">
                <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3.5">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-zinc-500" />
                    <h2 className="text-sm font-semibold text-zinc-900">
                      New Tenant Move-In Rates
                    </h2>
                  </div>
                  <span className="text-xs font-semibold text-zinc-900 tabular-money">
                    <MoneyText sen={moveInTotalSen} />
                  </span>
                </div>

                {enabledMoveInItems.length === 0 ? (
                  <p className="px-4 py-6 text-xs text-zinc-500">
                    No standard move-in fees configured.
                  </p>
                ) : (
                  <ul className="divide-y divide-zinc-100">
                    {enabledMoveInItems.map((item) => (
                      <li
                        key={item.id}
                        className="flex items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="truncate text-sm text-zinc-800">{item.label}</span>
                          {item.creditsDeposit && (
                            <span className="shrink-0 rounded-md border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">
                              Refundable deposit
                            </span>
                          )}
                        </div>
                        <span className="text-sm font-medium text-zinc-900 tabular-money">
                          <MoneyText sen={item.amountSen} />
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>

            {/* Calm Footer Tip */}
            <footer className="border-t border-zinc-200/80 pt-5 pb-8 text-center">
              <p className="text-xs text-zinc-500">
                Have your personal link? Open it to upload your payment receipt.
              </p>
            </footer>
          </>
        )}
      </main>

      {data.settings && (
        <ModalSheet
          open={paySheetOpen}
          onClose={() => setPaySheetOpen(false)}
          title="How to Pay"
          subtitle={data.settings.houseName || 'House Ledger'}
          maxWidthClass="sm:max-w-md"
        >
          <div className="space-y-4">
            <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-zinc-500">Receiving Bank</span>
                <span className="font-medium text-zinc-900">
                  {data.settings.bankName || 'House Bank'}
                </span>
              </div>
              {data.settings.bankAccountLast4 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-zinc-500">Account Ending</span>
                  <span className="font-mono text-xs font-medium text-zinc-900">
                    •••• {data.settings.bankAccountLast4}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-zinc-500">DuitNow QR</span>
                <span className="text-xs font-medium text-zinc-700">
                  {data.settings.hasDuitNowQr ? 'Available via personal link' : 'Bank transfer'}
                </span>
              </div>
            </div>

            <div className="flex items-start gap-3 rounded-xl border border-zinc-200 bg-white p-3.5 text-xs text-zinc-600 leading-relaxed">
              <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" />
              <p>
                To protect housemate privacy, the full DuitNow QR code, bank account number, and
                receipt upload live inside your personal tenant link. Open your personal link (or
                ask the house admin for yours) to pay and upload your transfer receipt.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setPaySheetOpen(false)}
              className="min-h-[44px] w-full rounded-xl bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-800"
            >
              Got it
            </button>
          </div>
        </ModalSheet>
      )}

      <FileViewerModal
        open={Boolean(viewingProof)}
        onClose={() => setViewingProof(null)}
        fileId={viewingProof?.fileId ?? null}
        fileName={viewingProof?.fileName}
        mimeType={viewingProof?.mimeType}
      />
    </div>
  );
}

interface PublicStatementCardProps {
  statement: TenantStatement;
  roomLabel?: string;
  expanded: boolean;
  onToggle: () => void;
  onViewProof: (proof: ActiveBillProof) => void;
}

function PublicStatementCard({
  statement,
  roomLabel,
  expanded,
  onToggle,
  onViewProof,
}: PublicStatementCardProps) {
  return (
    <article className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
      <div className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h3 className="text-base font-semibold text-zinc-900">{statement.tenantName}</h3>
            {roomLabel && (
              <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-600">
                {roomLabel}
              </span>
            )}
            {statement.isHouseLead && (
              <span className="rounded-md border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[11px] font-medium text-zinc-600">
                House Lead
              </span>
            )}
          </div>
          <StatusPill status={statement.status} />
        </div>

        {/* Compact Monospace Formula Strip */}
        <div className="mt-3 rounded-lg border border-zinc-200/80 bg-zinc-50 px-3 py-2 font-mono text-xs text-zinc-700 overflow-x-auto whitespace-nowrap ledger-scroll">
          {statement.formulaString}
        </div>

        {/* Financial Figures Row */}
        <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
            <div>
              <span className="text-zinc-500">Total </span>
              <span className="font-semibold text-zinc-900 tabular-money">
                <MoneyText sen={statement.totalDueSen} />
              </span>
            </div>

            {!statement.isHouseLead && (
              <>
                <div>
                  <span className="text-zinc-500">Confirmed paid </span>
                  <span className="font-medium text-emerald-700 tabular-money">
                    <MoneyText sen={statement.confirmedPaidSen} />
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500">
                    {statement.balanceSen < 0 ? 'Credit ' : 'Remaining '}
                  </span>
                  <span
                    className={`font-semibold tabular-money ${
                      statement.balanceSen > 0
                        ? 'text-zinc-900'
                        : statement.balanceSen < 0
                          ? 'text-emerald-700'
                          : 'text-emerald-700'
                    }`}
                  >
                    <MoneyText sen={Math.abs(statement.balanceSen)} />
                  </span>
                </div>
              </>
            )}

            {statement.pendingSubmissionCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                <Clock className="h-3 w-3" />
                {statement.pendingSubmissionCount} receipt waiting review
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
          >
            <span>{expanded ? 'Hide details' : `Details (${statement.lines.length})`}</span>
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Expandable Itemized Breakdown */}
      {expanded && (
        <div className="border-t border-zinc-100 bg-zinc-50/50 px-4 py-3">
          {statement.lines.length === 0 ? (
            <p className="text-xs text-zinc-500">No bill lines in this cycle.</p>
          ) : (
            <ul className="divide-y divide-zinc-200/70">
              {statement.lines.map((line) => (
                <li
                  key={`${line.billItemId}-${line.kind}`}
                  className="flex items-center justify-between gap-3 py-2.5 first:pt-0.5 last:pb-0.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-zinc-900">{line.label}</span>
                      {line.billProofFileId && (
                        <button
                          type="button"
                          onClick={() =>
                            onViewProof({
                              fileId: line.billProofFileId!,
                              fileName: line.billProofName ?? `${line.label} bill`,
                              mimeType: line.billProofMimeType,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:text-zinc-900"
                        >
                          <FileText className="h-3 w-3 text-zinc-500" />
                          View Bill
                        </button>
                      )}
                      {line.creditsDeposit && (
                        <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">
                          Credits deposit
                        </span>
                      )}
                    </div>
                    {line.splitDetail && (
                      <p className="mt-0.5 text-xs text-zinc-500">{line.splitDetail}</p>
                    )}
                  </div>

                  <span
                    className={`shrink-0 text-sm font-medium tabular-money ${
                      line.amountSen < 0 ? 'text-emerald-700' : 'text-zinc-900'
                    }`}
                  >
                    <MoneyText sen={line.amountSen} signed={line.amountSen < 0} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </article>
  );
}
