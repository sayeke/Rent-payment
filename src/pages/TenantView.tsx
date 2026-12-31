import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  ChevronDown,
  ChevronUp,
  Eye,
  History,
  Home,
  Loader2,
  Receipt,
  RefreshCw,
  Upload,
  Users,
  Vault,
} from 'lucide-react';
import { computeCycleOverview, computeTenantStatement } from '../../shared/calculator';
import type {
  CycleId,
  HouseSettings,
  PaymentSubmission,
  Tenant,
} from '../../shared/types';
import { resolveTenantPortal, resolveTenantPortalById } from '../lib/api';
import type { HouseDataState } from '../lib/useHouseData';
import { FileViewerModal } from '../components/shared/FileViewerModal';
import { MoneyText } from '../components/shared/MoneyText';
import { StatusPill } from '../components/shared/StatusPill';
import { findTenantByIdOrSlug, getTenantSlug } from '../components/shared/tenantSlug';
import { DuitNowPaySheet } from '../components/tenant/DuitNowPaySheet';
import { HouseVisibilitySection } from '../components/tenant/HouseVisibilitySection';
import { ReceiptUploadSheet } from '../components/tenant/ReceiptUploadSheet';
import {
  TenantBreakdownCard,
  type FileViewTarget,
} from '../components/tenant/TenantBreakdownCard';
import { TenantDepositTab } from '../components/tenant/TenantDepositTab';
import { TenantHeroCard } from '../components/tenant/TenantHeroCard';
import { TenantHistoryTab } from '../components/tenant/TenantHistoryTab';
import {
  formatDateTime,
  getCarriedForwardTenantIds,
  getRejectionReasonLabel,
  navigateSpa,
} from '../components/tenant/tenantHelpers';

type TenantTab = 'month' | 'history' | 'deposit';

interface PortalResolvedState {
  tenant: Tenant;
  house: HouseSettings;
  activeCycleId: CycleId;
  submissions: PaymentSubmission[];
}

export interface TenantViewProps {
  tenantId?: string;
  legacyToken?: string;
  data: HouseDataState;
  onNavigate?: (path: string) => void;
}

export function TenantView({ tenantId, legacyToken, data, onNavigate }: TenantViewProps): ReactElement {
  const [resolving, setResolving] = useState(true);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [resolveTick, setResolveTick] = useState(0);
  const [portal, setPortal] = useState<PortalResolvedState | null>(null);

  const [activeTab, setActiveTab] = useState<TenantTab>('month');
  const [selectedCycleId, setSelectedCycleId] = useState<CycleId>('');
  const [showHouseSection, setShowHouseSection] = useState(false);

  const [paySheetOpen, setPaySheetOpen] = useState(false);
  const [uploadSheetOpen, setUploadSheetOpen] = useState(false);
  const [viewerFile, setViewerFile] = useState<FileViewTarget | null>(null);
  const [optimisticSubmissions, setOptimisticSubmissions] = useState<PaymentSubmission[]>([]);
  const lastLiveSyncKeyRef = useRef<string>('');

  const activePortalKey = tenantId ? `id:${tenantId}` : `tok:${legacyToken || ''}`;
  const activeRouteNavigate = useCallback(
    (path: string) => {
      if (onNavigate) onNavigate(path);
      else navigateSpa(path);
    },
    [onNavigate],
  );

  // Resolve tenant identity + house payout instructions & submission metadata
  useEffect(() => {
    let cancelled = false;

    setResolving(true);
    setResolveError(null);
    setPortal(null);
    setOptimisticSubmissions([]);
    lastLiveSyncKeyRef.current = '';

    const request = tenantId
      ? resolveTenantPortalById(tenantId)
      : legacyToken
        ? resolveTenantPortal(legacyToken)
        : Promise.reject(new Error('Housemate not found.'));

    request
      .then((res) => {
        if (cancelled) return;
        setPortal(res);
        setSelectedCycleId((prev) => prev || res.activeCycleId || '');
        setResolving(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'Could not open this housemate page. Go back to the house overview and try again.';
        setResolveError(msg);
        setResolving(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activePortalKey, tenantId, legacyToken, resolveTick]);

  // Silently refresh portal metadata whenever public settings or submissions update in real time
  const livePrivateRefreshKey = useMemo(() => {
    const settingsVer = data.settings?.updatedAt ?? '';
    const subsSig = data.submissions
      .map((s) => `${s.id}:${s.status}:${s.updatedAt}:${s.hasReceiptFile ? 1 : 0}`)
      .join('|');
    return `${settingsVer}::${subsSig}`;
  }, [data.settings?.updatedAt, data.submissions]);

  useEffect(() => {
    if (!portal || resolving) return;
    if (!lastLiveSyncKeyRef.current) {
      lastLiveSyncKeyRef.current = livePrivateRefreshKey;
      return;
    }
    if (lastLiveSyncKeyRef.current === livePrivateRefreshKey) return;
    lastLiveSyncKeyRef.current = livePrivateRefreshKey;

    let cancelled = false;
    const request = tenantId
      ? resolveTenantPortalById(tenantId)
      : legacyToken
        ? resolveTenantPortal(legacyToken)
        : null;
    if (!request) return;

    request
      .then((res) => {
        if (!cancelled) {
          setPortal(res);
        }
      })
      .catch(() => {
        // Keep last good portal snapshot on transient refresh failure.
      });

    return () => {
      cancelled = true;
    };
  }, [livePrivateRefreshKey, portal, resolving, tenantId, legacyToken]);

  const fallbackTenant = useMemo(() => {
    if (!tenantId) return null;
    return findTenantByIdOrSlug(data.tenants, tenantId);
  }, [data.tenants, tenantId]);

  const tenant: Tenant | null = useMemo(() => {
    if (portal) {
      return data.tenants.find((t) => t.id === portal.tenant.id) ?? portal.tenant;
    }
    return fallbackTenant;
  }, [data.tenants, fallbackTenant, portal]);

  // Merge live public settings with authenticated private payout instructions from portal.house
  const settings: HouseSettings | null = useMemo(() => {
    if (!portal?.house && !data.settings) return null;
    if (!portal?.house) return data.settings;
    if (!data.settings) return portal.house;
    return {
      ...portal.house,
      ...data.settings,
      payeeName: portal.house.payeeName,
      payeeAliases: portal.house.payeeAliases,
      bankAccountNumber: portal.house.bankAccountNumber,
      duitNowId: portal.house.duitNowId,
      duitNowQrFileId: portal.house.duitNowQrFileId,
      duitNowQrMimeType: portal.house.duitNowQrMimeType,
      hasDuitNowQr: data.settings.hasDuitNowQr ?? portal.house.hasDuitNowQr,
    };
  }, [data.settings, portal?.house]);

  const sortedCycles = useMemo(
    () => [...data.cycles].sort((a, b) => b.id.localeCompare(a.id)),
    [data.cycles],
  );

  // Keep selectedCycleId synced when cycles load
  useEffect(() => {
    if (sortedCycles.length === 0) return;
    const exists = sortedCycles.some((c) => c.id === selectedCycleId);
    if (!exists) {
      const preferred =
        (portal?.activeCycleId &&
          sortedCycles.find((c) => c.id === portal.activeCycleId)?.id) ||
        sortedCycles.find((c) => c.status === 'open')?.id ||
        sortedCycles[0].id;
      setSelectedCycleId(preferred);
    }
  }, [portal?.activeCycleId, selectedCycleId, sortedCycles]);

  const activeCycle = useMemo(
    () => sortedCycles.find((c) => c.id === selectedCycleId) ?? sortedCycles[0] ?? null,
    [selectedCycleId, sortedCycles],
  );

  // Merge live public submission status updates with authenticated private receipt/OCR metadata
  const mergedSubmissions = useMemo(() => {
    const privateById = new Map<string, PaymentSubmission>();
    for (const sub of portal?.submissions ?? []) {
      privateById.set(sub.id, sub);
    }
    for (const sub of optimisticSubmissions) {
      privateById.set(sub.id, sub);
    }

    const seen = new Set<string>();
    const combined: PaymentSubmission[] = [];

    for (const liveSub of data.submissions) {
      seen.add(liveSub.id);
      const authSub = privateById.get(liveSub.id);
      if (authSub) {
        combined.push({
          ...authSub,
          ...liveSub,
          receiptFileId: liveSub.hasReceiptFile === false ? '' : authSub.receiptFileId,
          fileName: authSub.fileName,
          mimeType: authSub.mimeType,
          fileSizeBytes: authSub.fileSizeBytes,
          fileSha256: authSub.fileSha256,
          tenantNote: authSub.tenantNote,
          ocrResult: authSub.ocrResult,
        });
      } else {
        combined.push(liveSub);
      }
    }

    for (const sub of optimisticSubmissions) {
      if (!seen.has(sub.id)) {
        seen.add(sub.id);
        combined.push(sub);
      }
    }

    for (const sub of portal?.submissions ?? []) {
      if (!seen.has(sub.id)) {
        seen.add(sub.id);
        combined.push(sub);
      }
    }

    combined.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
    return combined;
  }, [data.submissions, optimisticSubmissions, portal?.submissions]);

  const allTenantsForCycle = useMemo(() => {
    if (!tenant) return data.tenants;
    if (data.tenants.some((t) => t.id === tenant.id)) return data.tenants;
    return [tenant, ...data.tenants];
  }, [data.tenants, tenant]);

  const carriedForwardIds = useMemo(() => {
    if (!activeCycle) return new Set<string>();
    return getCarriedForwardTenantIds(activeCycle.id, data.billItems, data.ledgerTransactions);
  }, [activeCycle, data.billItems, data.ledgerTransactions]);

  const cycleOverview = useMemo(() => {
    if (!activeCycle) return null;
    return computeCycleOverview({
      cycleId: activeCycle.id,
      tenants: allTenantsForCycle,
      billItems: data.billItems,
      ledgerTransactions: data.ledgerTransactions,
      submissions: mergedSubmissions,
      roundingMode: activeCycle.roundingMode,
      carriedForwardTenantIds: carriedForwardIds,
    });
  }, [
    activeCycle,
    allTenantsForCycle,
    carriedForwardIds,
    data.billItems,
    data.ledgerTransactions,
    mergedSubmissions,
  ]);

  const tenantStatement = useMemo(() => {
    if (!activeCycle || !tenant) return null;
    const fromOverview = cycleOverview?.statements.find((s) => s.tenantId === tenant.id);
    if (fromOverview) return fromOverview;

    const tenantNamesById: Record<string, string> = {};
    for (const t of allTenantsForCycle) {
      tenantNamesById[t.id] = t.name;
    }

    return computeTenantStatement({
      cycleId: activeCycle.id,
      tenant,
      billItems: data.billItems,
      ledgerTransactions: data.ledgerTransactions,
      submissions: mergedSubmissions,
      roundingMode: activeCycle.roundingMode,
      isCarriedForward: carriedForwardIds.has(tenant.id),
      tenantNamesById,
    });
  }, [
    activeCycle,
    allTenantsForCycle,
    carriedForwardIds,
    cycleOverview?.statements,
    data.billItems,
    data.ledgerTransactions,
    mergedSubmissions,
    tenant,
  ]);

  const myCycleSubmissions = useMemo(() => {
    if (!activeCycle || !tenant) return [];
    return mergedSubmissions
      .filter((s) => s.cycleId === activeCycle.id && s.tenantId === tenant.id)
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
  }, [activeCycle, mergedSubmissions, tenant]);

  const handleSubmissionCreated = useCallback((submission: PaymentSubmission) => {
    setOptimisticSubmissions((prev) => [submission, ...prev.filter((s) => s.id !== submission.id)]);
  }, []);

  // Loading state while opening housemate view (only when we don't already have live tenant data)
  if (resolving && !tenant) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center bg-[#F9FAFB] px-4 text-center">
        <Loader2 className="h-6 w-6 animate-spin text-[#111111]" />
        <p className="mt-3 text-sm font-medium text-[#111111]">Loading ledger…</p>
      </div>
    );
  }

  // Unavailable screen (only when neither portal API nor live Firestore snapshot resolved this housemate)
  if (!tenant || !settings) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#F9FAFB] px-4 py-10">
        <div className="w-full max-w-md rounded-lg border border-[#E8E8E8] bg-white p-6 text-center">
          <span className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-full bg-[#FEE2E2] text-[#991B1B]">
            <AlertCircle className="h-5 w-5" />
          </span>
          <h1 className="mt-4 text-base font-semibold tracking-tight text-[#111111]">
            Housemate page unavailable
          </h1>
          <p className="mt-1.5 text-sm text-[#5F6368]">
            {resolveError || 'Could not find this housemate profile.'}
          </p>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => activeRouteNavigate('/')}
              className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-2 rounded-md bg-[#111111] px-4 text-sm font-medium text-white hover:bg-[#27272A]"
            >
              <Home className="h-4 w-4" />
              <span>House Overview</span>
            </button>
            <button
              type="button"
              onClick={() => setResolveTick((n) => n + 1)}
              className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-md border border-[#D1D5DB] bg-white px-4 text-sm font-medium text-[#111111] hover:bg-[#F4F5F6]"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Retry</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-[#F9FAFB] text-[#111111]">
      {/* Sticky Compact Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#E8E8E8] bg-white">
        <div className="mx-auto flex max-w-xl items-center justify-between gap-2 px-4 py-2.5">
          {/* Left: Back to house overview + housemate switcher */}
          <div className="flex min-w-0 items-center gap-2">
            <a
              href="/"
              onClick={(event) => {
                event.preventDefault();
                activeRouteNavigate('/');
              }}
              aria-label="Back to house overview"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-[#E8E8E8] bg-[#F9FAFB] text-[#5F6368] hover:bg-[#F4F5F6] hover:text-[#111111]"
            >
              <ArrowLeft className="h-4 w-4" />
            </a>
            <div className="min-w-0">
              <p className="truncate text-xs text-[#5F6368]">{settings.houseName}</p>
              <div className="mt-0.5 flex items-center gap-1.5">
                {data.tenants.filter((t) => t.status === 'active').length > 1 ? (
                  <div className="relative min-w-0">
                    <select
                      aria-label="Switch housemate"
                      value={tenant.id}
                      onChange={(e) => {
                        const target = data.tenants.find((t) => t.id === e.target.value);
                        const slug = target
                          ? getTenantSlug(target, data.tenants)
                          : e.target.value;
                        activeRouteNavigate(`/tenant/${slug}`);
                      }}
                      className="max-w-[140px] appearance-none truncate bg-transparent pr-5 text-sm font-semibold tracking-tight text-[#111111] focus:outline-none sm:max-w-none"
                    >
                      {data.tenants
                        .filter((t) => t.status === 'active' || t.id === tenant.id)
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute top-1/2 right-0 h-3.5 w-3.5 -translate-y-1/2 text-[#5F6368]"
                      aria-hidden="true"
                    />
                  </div>
                ) : (
                  <span className="truncate text-sm font-semibold text-[#111111]">
                    {tenant.name}
                  </span>
                )}
                {tenant.roomLabel ? (
                  <span className="hidden truncate text-xs text-[#5F6368] sm:inline">
                    · {tenant.roomLabel}
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          {/* Right: Month Switcher dropdown */}
          {sortedCycles.length > 0 && activeCycle ? (
            <div className="relative shrink-0">
              <label htmlFor="tenant-month-select" className="sr-only">
                Select billing month
              </label>
              <select
                id="tenant-month-select"
                value={activeCycle.id}
                onChange={(e) => {
                  setSelectedCycleId(e.target.value);
                  if (activeTab !== 'month') setActiveTab('month');
                }}
                className="min-h-[38px] max-w-[140px] appearance-none truncate rounded-xl border border-[#E4E4E7] bg-white py-1.5 pr-7 pl-3 text-xs font-medium text-[#18181B] transition-colors hover:bg-[#FAFAFA] focus:border-[#18181B] focus:outline-none sm:max-w-none"
              >
                {sortedCycles.map((cycle) => (
                  <option key={cycle.id} value={cycle.id}>
                    {cycle.label}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute top-1/2 right-2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
                aria-hidden="true"
              />
            </div>
          ) : null}
        </div>
      </header>

      {/* Main Content Column */}
      <main className="mx-auto max-w-xl space-y-4 px-4 pt-4 pb-28">
        {data.error ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-[#FECDD3] bg-[#FFF1F2] px-3.5 py-3 text-xs text-[#BE123C]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{data.error}</span>
          </div>
        ) : null}

        {/* TAB 1: THIS MONTH */}
        {activeTab === 'month' ? (
          activeCycle && tenantStatement ? (
            <div className="space-y-4">
              {/* Hero Balance + 3-Step Tracker + Upload & How to Pay */}
              <TenantHeroCard
                tenant={tenant}
                cycle={activeCycle}
                statement={tenantStatement}
                onOpenUpload={() => setUploadSheetOpen(true)}
                onOpenHowToPay={() => setPaySheetOpen(true)}
              />

              {/* Itemized Breakdown */}
              <TenantBreakdownCard
                statement={tenantStatement}
                ledgerTransactions={data.ledgerTransactions}
                onViewBillProof={(file) => setViewerFile(file)}
              />

              {/* My Receipts for This Month */}
              {myCycleSubmissions.length > 0 ? (
                <section className="overflow-hidden rounded-2xl border border-[#E4E4E7] bg-white">
                  <div className="flex items-center justify-between border-b border-[#E4E4E7] px-4 py-3">
                    <div className="flex items-center gap-2">
                      <Receipt className="h-4 w-4 text-zinc-500" />
                      <h2 className="text-sm font-semibold tracking-tight text-[#18181B]">
                        My Receipts · {activeCycle.label}
                      </h2>
                    </div>
                    <span className="text-xs text-zinc-500 tabular-nums">
                      {myCycleSubmissions.length}
                    </span>
                  </div>

                  <ul className="divide-y divide-[#E4E4E7]">
                    {myCycleSubmissions.map((sub) => {
                      const shownAmount =
                        sub.confirmedAmountSen > 0
                          ? sub.confirmedAmountSen
                          : sub.declaredAmountSen ?? sub.ocrResult?.amountSen;
                      const receiptFileId = sub.receiptFileId;
                      return (
                        <li key={sub.id} className="space-y-2.5 p-4 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-[#18181B]">
                                {sub.fileName || 'Payment receipt'}
                              </p>
                              <p className="mt-0.5 text-[11px] text-zinc-500">
                                Uploaded {formatDateTime(sub.submittedAt)}
                              </p>
                            </div>
                            <StatusPill status={sub.status} compact />
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-zinc-600">
                            {shownAmount != null ? (
                              <span>
                                {sub.confirmedAmountSen > 0 ? 'Confirmed: ' : 'Amount: '}
                                <MoneyText
                                  sen={shownAmount}
                                  className={`font-semibold ${
                                    sub.confirmedAmountSen > 0 ? 'text-[#047857]' : 'text-[#18181B]'
                                  }`}
                                />
                              </span>
                            ) : null}
                            {sub.ocrResult?.referenceId ? (
                              <span className="font-mono text-[11px] text-zinc-500">
                                Ref: {sub.ocrResult.referenceId}
                              </span>
                            ) : null}
                          </div>

                          {sub.tenantNote ? (
                            <p className="text-[11px] text-zinc-500">Note: “{sub.tenantNote}”</p>
                          ) : null}

                          {sub.status === 'REJECTED' ? (
                            <div className="flex items-start gap-2 rounded-xl border border-[#FECDD3] bg-[#FFF1F2] px-3 py-2.5 text-[#BE123C]">
                              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                              <div className="min-w-0">
                                <p className="font-semibold">
                                  {getRejectionReasonLabel(sub.rejectionReasonCode)}
                                </p>
                                {sub.rejectionNote ? (
                                  <p className="mt-0.5">{sub.rejectionNote}</p>
                                ) : null}
                              </div>
                            </div>
                          ) : null}

                          <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            {receiptFileId ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setViewerFile({
                                    fileId: receiptFileId,
                                    fileName: sub.fileName || 'Payment receipt',
                                    mimeType: sub.mimeType,
                                  })
                                }
                                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-3 text-xs font-medium text-[#18181B] hover:bg-[#F4F4F5] sm:min-h-[36px]"
                              >
                                <Eye className="h-3.5 w-3.5 text-zinc-500" />
                                <span>View Receipt</span>
                              </button>
                            ) : sub.hasReceiptFile === false ? (
                              <span className="text-[11px] text-zinc-400">
                                Receipt image archived after verification
                              </span>
                            ) : null}

                            {sub.status === 'REJECTED' && !tenant.isHouseLead ? (
                              <button
                                type="button"
                                onClick={() => setUploadSheetOpen(true)}
                                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#18181B] px-3 text-xs font-medium text-white hover:bg-zinc-800 sm:min-h-[36px]"
                              >
                                <Upload className="h-3.5 w-3.5" />
                                <span>Upload Again</span>
                              </button>
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ) : null}

              {/* Collapsible Everyone in the House Section */}
              {cycleOverview && cycleOverview.statements.length > 0 ? (
                <div className="space-y-3 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowHouseSection((v) => !v)}
                    aria-expanded={showHouseSection}
                    className="flex min-h-[48px] w-full items-center justify-between gap-2 rounded-2xl border border-[#E4E4E7] bg-white px-4 py-3 text-left transition-colors hover:bg-[#FAFAFA]"
                  >
                    <div className="flex items-center gap-2.5">
                      <Users className="h-4 w-4 text-zinc-600" />
                      <div>
                        <p className="text-sm font-semibold text-[#18181B]">
                          Everyone in the House
                        </p>
                        <p className="text-[11px] text-zinc-500">
                          {cycleOverview.paidTenantCount} of{' '}
                          {cycleOverview.totalBillableTenantCount} paid · {activeCycle.label}
                        </p>
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-zinc-500">
                      <span>{showHouseSection ? 'Hide' : 'Show'}</span>
                      {showHouseSection ? (
                        <ChevronUp className="h-4 w-4" />
                      ) : (
                        <ChevronDown className="h-4 w-4" />
                      )}
                    </span>
                  </button>

                  {showHouseSection ? (
                    <HouseVisibilitySection
                      overview={cycleOverview}
                      submissions={mergedSubmissions}
                      currentTenantId={tenant.id}
                      onViewFile={(file) => setViewerFile(file)}
                      hideHeader
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="rounded-2xl border border-[#E4E4E7] bg-white px-5 py-10 text-center">
              <Calendar className="mx-auto h-6 w-6 text-zinc-400" />
              <p className="mt-2 text-sm font-medium text-[#18181B]">
                {data.loading ? 'Loading monthly bills…' : 'No billing month available yet'}
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                {data.loading
                  ? 'Fetching your latest rent and shared bills.'
                  : 'Your house admin has not opened a billing cycle yet.'}
              </p>
            </div>
          )
        ) : null}

        {/* TAB 2: HISTORY */}
        {activeTab === 'history' ? (
          <TenantHistoryTab
            tenant={tenant}
            cycles={data.cycles}
            billItems={data.billItems}
            submissions={mergedSubmissions}
            ledgerTransactions={data.ledgerTransactions}
            tenants={allTenantsForCycle}
            onViewFile={(file) => setViewerFile(file)}
          />
        ) : null}

        {/* TAB 3: DEPOSIT */}
        {activeTab === 'deposit' ? (
          <TenantDepositTab
            tenant={tenant}
            tenants={allTenantsForCycle}
            settings={settings}
            depositTransactions={data.depositTransactions}
          />
        ) : null}
      </main>

      {/* Fixed Mobile 3-Tab Bottom Thumb Bar */}
      <nav
        aria-label="Tenant navigation"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-[#E4E4E7] bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm"
      >
        <div className="mx-auto grid max-w-xl grid-cols-3">
          {(
            [
              { id: 'month', label: 'This Month', icon: Calendar },
              { id: 'history', label: 'History', icon: History },
              { id: 'deposit', label: 'Deposit', icon: Vault },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                aria-current={active ? 'page' : undefined}
                className={`relative flex min-h-[58px] flex-col items-center justify-center gap-1 px-2 text-[11px] font-medium transition-colors ${
                  active ? 'text-[#18181B]' : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                {active ? (
                  <span
                    aria-hidden="true"
                    className="absolute top-0 left-1/2 h-0.5 w-10 -translate-x-1/2 rounded-full bg-[#18181B]"
                  />
                ) : null}
                <Icon className={`h-5 w-5 ${active ? 'text-[#18181B]' : 'text-zinc-400'}`} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* How to Pay Sheet (DuitNow QR + 1-tap Copy) */}
      <DuitNowPaySheet
        open={paySheetOpen}
        onClose={() => setPaySheetOpen(false)}
        settings={settings}
        tenantToken={legacyToken}
        amountSen={
          tenantStatement && tenantStatement.balanceSen > 0 ? tenantStatement.balanceSen : null
        }
      />

      {/* Receipt Upload Sheet (Pre-submit Scanner + Compression + Submit) */}
      {activeCycle && tenantStatement ? (
        <ReceiptUploadSheet
          open={uploadSheetOpen}
          onClose={() => setUploadSheetOpen(false)}
          tenantId={tenant.id}
          token={legacyToken}
          cycle={activeCycle}
          statement={tenantStatement}
          settings={settings}
          existingSubmissions={mergedSubmissions}
          onSubmitted={handleSubmissionCreated}
        />
      ) : null}

      {/* File Viewer Modal (Canvas PDF + Zoomable Image) */}
      <FileViewerModal
        open={Boolean(viewerFile)}
        onClose={() => setViewerFile(null)}
        fileId={viewerFile?.fileId ?? null}
        fileName={viewerFile?.fileName}
        mimeType={viewerFile?.mimeType}
        tenantToken={legacyToken}
      />
    </div>
  );
}
