import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  Clock,
  FileText,
  QrCode,
  Shield,
} from 'lucide-react';
import { computeCycleOverview } from '../../shared/calculator';
import { formatCompactRm } from '../../shared/money';
import type {
  BillItem,
  CycleId,
  DepositTransaction,
  Sen,
  TenantStatement,
} from '../../shared/types';
import type { HouseDataState } from '../lib/useHouseData';
import { StatusPill } from '../components/shared/StatusPill';
import { MoneyText } from '../components/shared/MoneyText';
import { FileViewerModal } from '../components/shared/FileViewerModal';
import { HouseLogo } from '../components/shared/HouseLogo';
import { getTenantSlug } from '../components/shared/tenantSlug';
import { DuitNowPaySheet } from '../components/tenant/DuitNowPaySheet';
import {
  getTenantAvatarTone,
  getTenantInitials,
} from '../components/shared/tenantAvatar';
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
  const [moveInExpandedMobile, setMoveInExpandedMobile] = useState(false);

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

  // Latest buy-in deposit payout credit per tenant (e.g. "Gets +RM 350.00 (RM 1,050 ÷ 3 from Albar)")
  const payoutByTenantId = useMemo(() => {
    const map: Record<string, { totalCreditSen: Sen; latest: DepositTransaction }> = {};
    const sorted = [...data.depositTransactions].sort((a, b) =>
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
  }, [data.depositTransactions]);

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
    <div className="min-h-dvh bg-[#F9FAFB] text-[#111111]">
      {/* Flat Minimal Top Bar — Zero Clipping on Phones */}
      <header className="sticky top-0 z-30 border-b border-[#E8E8E8] bg-white">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-2 px-4 sm:gap-3 sm:px-6">
          <div className="flex shrink-0 items-center gap-2">
            <HouseLogo size={26} />
            <span className="whitespace-nowrap text-sm font-semibold tracking-tight text-[#111111]">
              {data.settings?.houseName || 'C-20-24'}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {data.settings && (
              <button
                type="button"
                onClick={() => setPaySheetOpen(true)}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-[#111111] px-3 text-xs font-medium text-white hover:bg-[#27272A] sm:text-[13px]"
              >
                <QrCode className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">Pay / QR</span>
                <span className="hidden sm:inline">Bank num / QR</span>
              </button>
            )}

            <button
              type="button"
              aria-label="Admin"
              onClick={() => onNavigate('/admin')}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[#D1D5DB] bg-white px-2.5 text-xs font-medium text-[#5F6368] hover:bg-[#F4F5F6] hover:text-[#111111] sm:px-3 sm:text-[13px]"
            >
              <Shield className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Admin</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-4 px-4 pt-5 pb-16 sm:space-y-5 sm:px-6 sm:py-8 sm:pb-10">
        {isInitialLoading ? (
          <div className="space-y-4">
            <div className="h-12 w-48 animate-pulse rounded-md bg-[#ECEEF0]" />
            <div className="h-14 animate-pulse rounded-lg border border-[#E8E8E8] bg-white sm:h-24" />
            <div className="h-64 animate-pulse rounded-lg border border-[#E8E8E8] bg-white" />
          </div>
        ) : (
          <>
            {/* Screen Title & Clean Month Switcher Row */}
            <div>
              <div className="flex items-center justify-between gap-2">
                {sortedCycles.length > 1 ? (
                  <div className="relative min-w-0">
                    <label htmlFor="house-month-select" className="sr-only">
                      Select billing month
                    </label>
                    <select
                      id="house-month-select"
                      aria-label="Select billing month"
                      value={activeCycle?.id ?? ''}
                      onChange={(e) => setSelectedCycleId(e.target.value)}
                      className="max-w-full appearance-none truncate bg-transparent pr-7 text-2xl font-semibold tracking-tight text-[#111111] focus:outline-none"
                    >
                      {sortedCycles.map((cycle) => (
                        <option key={cycle.id} value={cycle.id}>
                          {cycle.label}
                          {cycle.status === 'closed' ? ' (Closed)' : ''}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute right-0.5 top-1/2 h-5 w-5 -translate-y-1/2 text-[#5F6368]"
                      aria-hidden="true"
                    />
                  </div>
                ) : (
                  <h1 className="truncate text-2xl font-semibold tracking-tight text-[#111111]">
                    {activeCycle ? activeCycle.label : data.settings?.houseName || 'C-20-24'}
                  </h1>
                )}

                {activeCycle && (
                  <div className="shrink-0">
                    <StatusPill status={activeCycle.status === 'open' ? 'OPEN' : 'CLOSED'} />
                  </div>
                )}
              </div>
              <p className="mt-1 text-xs text-[#5F6368] sm:text-sm">
                {activeCycle ? `Due ${formatShortDate(activeCycle.dueDate)} · ` : ''}
                Tap your name to pay or upload
              </p>
            </div>

            {/* Compact Mobile Progress Strip (keeps all housemates above the fold) */}
            <section
              aria-label="Monthly progress"
              className="rounded-lg border border-[#E8E8E8] bg-white px-4 py-3 sm:hidden"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-[#5F6368]">
                  {overview && overview.pendingReviewCount > 0 ? (
                    <span className="inline-flex items-center gap-1 text-[#92400E]">
                      <Clock className="h-3.5 w-3.5 shrink-0" />
                      {overview.pendingReviewCount} pending review
                    </span>
                  ) : (
                    `${overview?.paidTenantCount ?? 0} of ${overview?.totalBillableTenantCount ?? 0} paid`
                  )}
                </span>
                <span
                  className={`font-semibold tabular-money ${
                    (overview?.totalOutstandingSen ?? 0) > 0 ? 'text-[#111111]' : 'text-[#1F6F5C]'
                  }`}
                >
                  {overview && overview.totalOutstandingSen === 0 ? (
                    'All settled'
                  ) : (
                    <>
                      <MoneyText sen={overview?.totalOutstandingSen ?? 0} /> left
                    </>
                  )}
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#ECEEF0]">
                {collectionPct > 0 && (
                  <div
                    className="h-full rounded-full bg-[#1F6F5C] transition-[width] duration-300"
                    style={{ width: `${collectionPct}%` }}
                  />
                )}
              </div>
            </section>

            {/* Desktop 3-Column KPI Strip */}
            <section
              aria-label="Monthly summary"
              className="hidden divide-x divide-[#E8E8E8] overflow-hidden rounded-lg border border-[#E8E8E8] bg-white sm:grid sm:grid-cols-3"
            >
              <div className="px-5 py-4">
                <p className="text-xs font-medium text-[#5F6368]">Expected</p>
                <p className="mt-1.5 text-[26px] font-semibold leading-tight tracking-tight text-[#111111] tabular-money">
                  <MoneyText sen={overview?.collectibleExpectedSen ?? 0} />
                </p>
                <p className="mt-1 text-xs text-[#5F6368]">
                  {overview?.totalBillableTenantCount ?? 0} billable housemate
                  {(overview?.totalBillableTenantCount ?? 0) === 1 ? '' : 's'}
                </p>
              </div>

              <div className="px-5 py-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-[#5F6368]">Collected</p>
                  <span className="text-xs font-medium text-[#1F6F5C] tabular-money">
                    {collectionPct}%
                  </span>
                </div>
                <p className="mt-1.5 text-[26px] font-semibold leading-tight tracking-tight text-[#1F6F5C] tabular-money">
                  <MoneyText sen={overview?.collectiblePaidSen ?? 0} />
                </p>
                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#ECEEF0]">
                  {collectionPct > 0 && (
                    <div
                      className="h-full rounded-full bg-[#1F6F5C] transition-[width] duration-300"
                      style={{ width: `${collectionPct}%` }}
                    />
                  )}
                </div>
              </div>

              <div className="px-5 py-4">
                <p className="text-xs font-medium text-[#5F6368]">Outstanding</p>
                <p
                  className={`mt-1.5 text-[26px] font-semibold leading-tight tracking-tight tabular-money ${
                    (overview?.totalOutstandingSen ?? 0) > 0
                      ? 'text-[#111111]'
                      : 'text-[#1F6F5C]'
                  }`}
                >
                  <MoneyText sen={overview?.totalOutstandingSen ?? 0} />
                </p>
                <p className="mt-1 text-xs text-[#5F6368]">
                  {overview && overview.pendingReviewCount > 0 ? (
                    <span className="inline-flex items-center gap-1 text-[#92400E]">
                      <Clock className="h-3 w-3" />
                      {overview.pendingReviewCount} receipt
                      {overview.pendingReviewCount === 1 ? '' : 's'} pending review
                    </span>
                  ) : overview && overview.totalOutstandingSen === 0 ? (
                    'Everyone settled for this month'
                  ) : (
                    `${overview?.paidTenantCount ?? 0} of ${overview?.totalBillableTenantCount ?? 0} paid in full`
                  )}
                </p>
              </div>
            </section>

            {/* Primary Content: Housemates first on mobile, Utility bills right below */}
            <div className="flex flex-col gap-4 sm:gap-5">
              {/* Attached Utility Bill Proofs (below Housemates on mobile, above on desktop) */}
              {cycleBillProofs.length > 0 && (
                <section className="order-2 flex flex-wrap items-center gap-2 rounded-lg border border-[#E8E8E8] bg-white px-4 py-2.5 sm:order-1">
                  <span className="text-xs font-medium text-[#5F6368]">Utility bills:</span>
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
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[#E8E8E8] bg-[#F9FAFB] px-2.5 text-xs font-medium text-[#111111] hover:border-[#D1D5DB] hover:bg-[#F4F5F6]"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-[#5F6368]" />
                      <span>{bill.label}</span>
                    </button>
                  ))}
                </section>
              )}

              {/* Unified Housemates Ledger — Totals First, Itemized Details on Click */}
              <section
                aria-label="Monthly breakdown by housemate"
                className="order-1 overflow-hidden rounded-lg border border-[#E8E8E8] bg-white sm:order-2"
              >
                <div className="flex items-center justify-between gap-2 border-b border-[#E8E8E8] px-4 py-3 sm:px-5 sm:py-3.5">
                  <h2 className="text-base font-semibold tracking-tight text-[#111111]">
                    Housemates
                  </h2>
                  {overview && overview.statements.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleExpandAll}
                      className="whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium text-[#5F6368] hover:bg-[#F4F5F6] hover:text-[#111111]"
                    >
                      {allExpanded ? 'Collapse all' : 'Expand all'}
                    </button>
                  )}
                </div>

                {!overview || overview.statements.length === 0 ? (
                  <div className="px-6 py-12 text-center">
                    <p className="text-sm font-medium text-[#111111]">No housemate bills yet</p>
                    <p className="mt-1 text-xs text-[#5F6368]">
                      Add housemates and monthly bills in Admin to see everyone&apos;s totals here.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-[#F1F2F3]">
                    {overview.statements.map((stmt, idx) => (
                      <PublicStatementRow
                        key={stmt.tenantId}
                        statement={stmt}
                        avatarIndex={idx}
                        roomLabel={tenantsById[stmt.tenantId]?.roomLabel}
                        expanded={Boolean(expandedTenants[stmt.tenantId])}
                        onToggle={() => toggleExpand(stmt.tenantId)}
                        onOpenTenant={() => {
                          const target = tenantsById[stmt.tenantId];
                          const slug = target
                            ? getTenantSlug(target, data.tenants)
                            : stmt.tenantId;
                          onNavigate(`/tenant/${slug}`);
                        }}
                        onViewProof={(proof) => setViewingProof(proof)}
                      />
                    ))}
                  </div>
                )}
              </section>
            </div>

            {/* Bottom 2-Column Equal-Height Grid: Deposit Counter & Move-In Rates */}
            <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {/* Deposit Counter */}
              <div className="flex flex-col overflow-hidden rounded-lg border border-[#E8E8E8] bg-white">
                <div className="flex items-center justify-between border-b border-[#E8E8E8] px-4 py-3 sm:px-5 sm:py-3.5">
                  <h2 className="text-base font-semibold tracking-tight text-[#111111]">
                    Deposit Counter
                  </h2>
                  <span className="text-sm font-semibold text-[#111111] tabular-money">
                    <MoneyText sen={totalDepositPoolSen} />
                  </span>
                </div>

                {depositTenants.length === 0 ? (
                  <p className="px-4 py-6 text-xs text-[#5F6368] sm:px-5">
                    No deposits recorded yet.
                  </p>
                ) : (
                  <ul className="divide-y divide-[#F1F2F3]">
                    {depositTenants.map((tenant, idx) => {
                      const tone = getTenantAvatarTone(tenant.name, idx);
                      const payout = payoutByTenantId[tenant.id];
                      return (
                        <li
                          key={tenant.id}
                          className="flex items-start justify-between gap-3 px-4 py-3 sm:px-5"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold"
                                style={{ backgroundColor: tone.bg, color: tone.text }}
                                aria-hidden="true"
                              >
                                {getTenantInitials(tenant.name)}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  onNavigate(`/tenant/${getTenantSlug(tenant, data.tenants)}`)
                                }
                                className="truncate text-sm font-medium text-[#111111] hover:text-[#1F6F5C] hover:underline"
                              >
                                {tenant.name}
                              </button>
                              {tenant.isHouseLead && (
                                <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[11px] font-medium text-[#374151]">
                                  Admin
                                </span>
                              )}
                              {tenant.status === 'moved_out' && (
                                <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[11px] font-medium text-[#5F6368]">
                                  Moved out
                                </span>
                              )}
                            </div>
                            {payout && (
                              <p className="mt-1 pl-8 text-xs font-medium text-[#1F6F5C] tabular-money">
                                Gets +<MoneyText sen={payout.totalCreditSen} />
                                {payout.latest.sourceDepositTotalSen && payout.latest.splitCount
                                  ? ` (${formatCompactRm(payout.latest.sourceDepositTotalSen)} ÷ ${payout.latest.splitCount}${payout.latest.sourceTenantName ? ` from ${payout.latest.sourceTenantName}` : ''})`
                                  : ''}
                              </p>
                            )}
                          </div>
                          <span className="shrink-0 pt-0.5 text-sm font-semibold text-[#111111] tabular-money">
                            <MoneyText sen={tenant.depositBalanceSen} />
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {/* New Tenant Move-In Rates (collapsible on mobile, open on desktop) */}
              <div className="flex flex-col overflow-hidden rounded-lg border border-[#E8E8E8] bg-white">
                {/* Mobile collapsible header */}
                <button
                  type="button"
                  onClick={() => setMoveInExpandedMobile((prev) => !prev)}
                  aria-expanded={moveInExpandedMobile}
                  className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left hover:bg-[#F9FAFB] md:hidden"
                >
                  <h2 className="text-base font-semibold tracking-tight text-[#111111]">
                    Move-In Rates
                  </h2>
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#111111] tabular-money">
                    <MoneyText sen={moveInTotalSen} />
                    <ChevronDown
                      className={`h-4 w-4 shrink-0 text-[#5F6368] transition-transform duration-150 ${
                        moveInExpandedMobile ? 'rotate-180' : ''
                      }`}
                    />
                  </span>
                </button>

                {/* Desktop always-visible header */}
                <div className="hidden items-center justify-between border-b border-[#E8E8E8] px-5 py-3.5 md:flex">
                  <h2 className="text-base font-semibold tracking-tight text-[#111111]">
                    Move-In Rates
                  </h2>
                  <span className="text-sm font-semibold text-[#111111] tabular-money">
                    <MoneyText sen={moveInTotalSen} />
                  </span>
                </div>

                <div
                  className={`${
                    moveInExpandedMobile
                      ? 'flex flex-1 flex-col border-t border-[#E8E8E8] md:border-t-0'
                      : 'hidden md:flex md:flex-1 md:flex-col'
                  }`}
                >
                  {enabledMoveInItems.length === 0 ? (
                    <p className="px-4 py-6 text-xs text-[#5F6368] sm:px-5">
                      No standard move-in fees configured.
                    </p>
                  ) : (
                    <ul className="divide-y divide-[#F1F2F3]">
                      {enabledMoveInItems.map((item) => (
                        <li
                          key={item.id}
                          className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-sm text-[#111111]">{item.label}</span>
                            {item.creditsDeposit && (
                              <span className="shrink-0 rounded-full bg-[#DCFCE7] px-2 py-0.5 text-[11px] font-medium text-[#14532D]">
                                Refundable
                              </span>
                            )}
                          </div>
                          <span className="shrink-0 text-sm font-medium text-[#111111] tabular-money">
                            <MoneyText sen={item.amountSen} />
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-auto border-t border-[#F1F2F3] bg-[#F9FAFB] px-4 py-3 text-xs text-[#5F6368] sm:px-5">
                    A new housemate&apos;s refundable deposit is split equally among existing deposit
                    holders once confirmed.
                  </p>
                </div>
              </div>
            </section>
          </>
        )}
      </main>

      {data.settings && (
        <DuitNowPaySheet
          open={paySheetOpen}
          onClose={() => setPaySheetOpen(false)}
          settings={data.settings}
        />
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

interface PublicStatementRowProps {
  statement: TenantStatement;
  avatarIndex: number;
  roomLabel?: string;
  expanded: boolean;
  onToggle: () => void;
  onOpenTenant: () => void;
  onViewProof: (proof: ActiveBillProof) => void;
}

function PublicStatementRow({
  statement,
  avatarIndex,
  roomLabel,
  expanded,
  onToggle,
  onOpenTenant,
  onViewProof,
}: PublicStatementRowProps) {
  const tone = getTenantAvatarTone(statement.tenantName, avatarIndex);
  const showPartialSubline =
    !statement.isHouseLead &&
    (statement.confirmedPaidSen > 0 || statement.balanceSen < 0);
  const showPayCta = !statement.isHouseLead && statement.balanceSen > 0;

  return (
    <div>
      {/* Collapsed Summary Row — Zero Wrapping/Crowding on Mobile */}
      <div className="px-4 py-3.5 sm:flex sm:items-center sm:justify-between sm:gap-3 sm:px-5">
        {/* Top Row on Mobile / Left Cluster on Desktop */}
        <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
          <button
            type="button"
            onClick={onOpenTenant}
            className="flex min-w-0 flex-1 items-center gap-2.5 text-left sm:gap-3"
          >
            <span
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold sm:h-8 sm:w-8"
              style={{ backgroundColor: tone.bg, color: tone.text }}
              aria-hidden="true"
            >
              {getTenantInitials(statement.tenantName)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <span className="truncate text-[15px] font-semibold text-[#111111] sm:text-sm">
                  {statement.tenantName}
                </span>
                {statement.isHouseLead && (
                  <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[11px] font-medium text-[#374151]">
                    Admin
                  </span>
                )}
                {roomLabel && (
                  <span className="truncate text-xs text-[#5F6368]">{roomLabel}</span>
                )}
              </div>
              {showPartialSubline && (
                <p className="mt-0.5 text-xs text-[#5F6368] tabular-money">
                  Paid{' '}
                  <span className="font-medium text-[#1F6F5C]">
                    <MoneyText sen={statement.confirmedPaidSen} />
                  </span>
                  {' · '}
                  {statement.balanceSen < 0 ? 'Credit ' : 'Left '}
                  <span className="font-medium text-[#111111]">
                    <MoneyText sen={Math.abs(statement.balanceSen)} />
                  </span>
                </p>
              )}
              {statement.pendingSubmissionCount > 0 && (
                <p className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-[#92400E]">
                  <Clock className="h-3 w-3 shrink-0" />
                  {statement.pendingSubmissionCount} receipt waiting review
                </p>
              )}
            </div>
          </button>

          {/* Amount + Status Pill */}
          <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
            <span className="text-[15px] font-semibold text-[#111111] tabular-money sm:order-2 sm:min-w-[84px] sm:text-right">
              <MoneyText sen={statement.totalDueSen} />
            </span>
            <div className="sm:order-1">
              <StatusPill status={statement.status} compact />
            </div>
          </div>
        </div>

        {/* Bottom Compact Action Row on Mobile / Right Controls on Desktop */}
        <div className="mt-2.5 flex items-center justify-between gap-2 pl-11 sm:mt-0 sm:ml-3 sm:shrink-0 sm:justify-end sm:pl-0">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[#E8E8E8] bg-white px-2.5 text-xs font-medium text-[#5F6368] hover:border-[#D1D5DB] hover:bg-[#F4F5F6] hover:text-[#111111]"
          >
            <span>{expanded ? 'Hide' : `Details (${statement.lines.length})`}</span>
            <ChevronDown
              className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${
                expanded ? 'rotate-180' : ''
              }`}
            />
          </button>

          <button
            type="button"
            onClick={onOpenTenant}
            className={`inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors sm:hidden ${
              showPayCta
                ? 'bg-[#111111] text-white hover:bg-[#27272A]'
                : 'border border-[#E8E8E8] bg-[#F9FAFB] text-[#111111] hover:bg-[#F4F5F6]'
            }`}
          >
            <span>{showPayCta ? 'Pay / Upload' : 'Open'}</span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </button>
        </div>
      </div>

      {/* Expandable Itemized Breakdown — Shown ONLY After Clicking Details */}
      <div className="disclosure-grid" data-open={expanded ? 'true' : 'false'}>
        <div className="disclosure-inner">
          <div className="border-t border-[#F1F2F3] bg-[#F9FAFB] px-5 py-3.5 sm:pl-16">
            {statement.lines.length === 0 ? (
              <p className="text-xs text-[#5F6368]">No bill items in this month.</p>
            ) : (
              <ul className="divide-y divide-[#ECEEF0]">
                {statement.lines.map((line) => (
                  <li
                    key={`${line.billItemId}-${line.kind}`}
                    className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm text-[#111111]">{line.label}</span>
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
                            className="inline-flex h-6 items-center gap-1 rounded border border-[#E8E8E8] bg-white px-2 text-[11px] font-medium text-[#5F6368] hover:border-[#D1D5DB] hover:text-[#111111]"
                          >
                            <FileText className="h-3 w-3" />
                            Bill
                          </button>
                        )}
                        {line.creditsDeposit && (
                          <span className="rounded-full bg-[#DCFCE7] px-2 py-0.5 text-[11px] font-medium text-[#14532D]">
                            Deposit
                          </span>
                        )}
                      </div>
                      {line.splitDetail && (
                        <p className="mt-0.5 text-xs text-[#5F6368]">{line.splitDetail}</p>
                      )}
                    </div>

                    <span
                      className={`shrink-0 text-sm font-medium tabular-money ${
                        line.amountSen < 0 ? 'text-[#1F6F5C]' : 'text-[#111111]'
                      }`}
                    >
                      <MoneyText sen={line.amountSen} signed={line.amountSen < 0} />
                    </span>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-3 flex items-center justify-between border-t border-[#E8E8E8] pt-2.5 text-xs">
              <button
                type="button"
                onClick={onOpenTenant}
                className="inline-flex items-center gap-1 font-medium text-[#1F6F5C] hover:underline"
              >
                <span>Open {statement.tenantName}&apos;s page</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <span className="font-semibold text-[#111111] tabular-money">
                Total <MoneyText sen={statement.totalDueSen} />
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
