import { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeft,
  CalendarPlus,
  ChevronDown,
  ExternalLink,
  FileCheck2,
  Home,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  Receipt,
  RefreshCw,
  Settings,
  ShieldAlert,
  Users,
  Vault,
} from 'lucide-react';
import { computeCycleOverview } from '../../shared/calculator';
import type {
  AdminTenantWithToken,
  CycleId,
  HouseSettings,
  PaymentSubmission,
} from '../../shared/types';
import {
  AuthPopupError,
  auth,
  signInWithGoogle,
  signOutAdmin,
} from '../lib/firebase';
import {
  checkAdminMe,
  fetchAdminSettings,
  fetchAdminSubmissions,
  fetchAdminTenantsWithTokens,
} from '../lib/api';
import type { HouseDataState } from '../lib/useHouseData';
import { ModalSheet } from '../components/shared/ModalSheet';
import { HouseLogo } from '../components/shared/HouseLogo';
import { AdminOverviewTab } from '../components/admin/AdminOverviewTab';
import { AdminBillsTab } from '../components/admin/AdminBillsTab';
import { AdminReceiptsTab } from '../components/admin/AdminReceiptsTab';
import { AdminTenantsTab } from '../components/admin/AdminTenantsTab';
import { AdminDepositsTab } from '../components/admin/AdminDepositsTab';
import { AdminSettingsTab } from '../components/admin/AdminSettingsTab';
import { MonthRolloverModal } from '../components/admin/MonthRolloverModal';
import {
  extractErrorMessage,
  getDefaultCycleId,
  sortCyclesDesc,
} from '../components/admin/adminUtils';

export interface AdminViewProps {
  data: HouseDataState;
  subPath?: string;
  onNavigate: (path: string, replace?: boolean) => void;
}

type AdminTab = 'overview' | 'bills' | 'receipts' | 'tenants' | 'deposits' | 'settings';

const VALID_TABS: readonly AdminTab[] = [
  'overview',
  'bills',
  'receipts',
  'tenants',
  'deposits',
  'settings',
];

function parseTabFromSubPath(subPath?: string): AdminTab {
  const clean = (subPath || '').split('/')[0]?.toLowerCase() as AdminTab;
  return VALID_TABS.includes(clean) ? clean : 'overview';
}

type AdminAuthStatus =
  | { state: 'initializing' }
  | { state: 'signed_out' }
  | { state: 'verifying'; user: User }
  | { state: 'denied'; user: User; message: string }
  | { state: 'error'; user: User; message: string }
  | { state: 'verified'; user: User; email: string };

export function AdminView({ data, subPath, onNavigate }: AdminViewProps) {
  const [authStatus, setAuthStatus] = useState<AdminAuthStatus>({ state: 'initializing' });
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<{
    message: string;
    standaloneUrl?: string;
  } | null>(null);

  const [activeTab, setActiveTab] = useState<AdminTab>(() => parseTabFromSubPath(subPath));
  const [selectedCycleId, setSelectedCycleId] = useState<CycleId | null>(null);
  const [newMonthModalOpen, setNewMonthModalOpen] = useState(false);
  const [moreDrawerOpen, setMoreDrawerOpen] = useState(false);

  // Admin-only data (personal tenant tokens, full payout settings, private OCR/file submissions)
  const [adminTenants, setAdminTenants] = useState<AdminTenantWithToken[]>([]);
  const [loadingAdminTenants, setLoadingAdminTenants] = useState(false);
  const [adminSettings, setAdminSettings] = useState<HouseSettings | null>(null);
  const [adminSubmissions, setAdminSubmissions] = useState<PaymentSubmission[]>([]);
  const [loadingAdminSubmissions, setLoadingAdminSubmissions] = useState(false);

  // Cross-tab focus shortcuts
  const [receiptTenantFilter, setReceiptTenantFilter] = useState<string | null>(null);
  const [initialSubmissionId, setInitialSubmissionId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const id = new URLSearchParams(window.location.search).get('submission');
    return id && id.trim() ? id.trim() : null;
  });
  const [prefillMiscTenantId, setPrefillMiscTenantId] = useState<string | null>(null);

  // Keep activeTab and optional ?submission= synced when URL changes
  useEffect(() => {
    setActiveTab(parseTabFromSubPath(subPath));
    const id = new URLSearchParams(window.location.search).get('submission');
    if (id && id.trim()) {
      setInitialSubmissionId(id.trim());
    }
  }, [subPath]);

  const switchTab = useCallback(
    (tab: AdminTab) => {
      setActiveTab(tab);
      setMoreDrawerOpen(false);
      const targetPath = tab === 'overview' ? '/admin' : `/admin/${tab}`;
      if (window.location.pathname !== targetPath) {
        onNavigate(targetPath);
      }
    },
    [onNavigate],
  );

  // Verify admin access against server allowlist
  const verifyCurrentUser = useCallback(async (user: User) => {
    setAuthStatus({ state: 'verifying', user });
    try {
      const me = await checkAdminMe();
      if (me.isAdmin) {
        setAuthStatus({
          state: 'verified',
          user,
          email: me.email || user.email || '',
        });
      } else {
        setAuthStatus({
          state: 'denied',
          user,
          message: me.error || 'This Google account is not authorized to manage this house.',
        });
      }
    } catch (err) {
      setAuthStatus({
        state: 'error',
        user,
        message: extractErrorMessage(err, 'Could not verify admin access. Please try again.'),
      });
    }
  }, []);

  // Watch auth state
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      if (!user) {
        setAuthStatus({ state: 'signed_out' });
        setAdminTenants([]);
        setAdminSettings(null);
        setAdminSubmissions([]);
        return;
      }
      void verifyCurrentUser(user);
    });
    return () => unsub();
  }, [verifyCurrentUser]);

  // Fetch admin tenants with personal portal tokens once verified
  const refreshAdminTenants = useCallback(async () => {
    setLoadingAdminTenants(true);
    try {
      const list = await fetchAdminTenantsWithTokens();
      setAdminTenants(list);
    } catch {
      // Keep existing list on transient refresh failure
    } finally {
      setLoadingAdminTenants(false);
    }
  }, []);

  const refreshAdminSettings = useCallback(async () => {
    try {
      const fullSettings = await fetchAdminSettings();
      setAdminSettings(fullSettings);
    } catch {
      // Keep existing settings on transient refresh failure
    }
  }, []);

  const refreshAdminSubmissions = useCallback(async () => {
    setLoadingAdminSubmissions(true);
    try {
      const fullList = await fetchAdminSubmissions();
      setAdminSubmissions(fullList);
    } catch {
      // Keep existing list on transient refresh failure
    } finally {
      setLoadingAdminSubmissions(false);
    }
  }, []);

  useEffect(() => {
    if (authStatus.state === 'verified') {
      void refreshAdminTenants();
      void refreshAdminSettings();
      void refreshAdminSubmissions();
    }
  }, [authStatus.state, refreshAdminTenants, refreshAdminSettings, refreshAdminSubmissions]);

  // Re-fetch full admin submissions whenever public realtime submissions change
  const publicSubmissionsSignature = useMemo(
    () => data.submissions.map((s) => `${s.id}:${s.status}:${s.updatedAt}`).join('|'),
    [data.submissions],
  );

  useEffect(() => {
    if (authStatus.state !== 'verified') return;
    if (data.submissions.length === 0 && adminSubmissions.length === 0) return;
    void refreshAdminSubmissions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authStatus.state, publicSubmissionsSignature]);

  const effectiveSettings = useMemo<HouseSettings | null>(() => {
    if (adminSettings && data.settings) {
      return {
        ...data.settings,
        ...adminSettings,
      };
    }
    return adminSettings ?? data.settings;
  }, [adminSettings, data.settings]);

  const effectiveSubmissions = useMemo<PaymentSubmission[]>(() => {
    if (adminSubmissions.length === 0) return data.submissions;
    if (data.submissions.length === 0) return adminSubmissions;

    const privateById = new Map<string, PaymentSubmission>();
    for (const sub of adminSubmissions) {
      privateById.set(sub.id, sub);
    }

    const merged: PaymentSubmission[] = data.submissions.map((pub) => {
      const priv = privateById.get(pub.id);
      if (!priv) return pub;
      return {
        ...priv,
        ...pub,
        receiptFileId: pub.hasReceiptFile === false ? '' : (priv.receiptFileId ?? pub.receiptFileId),
        fileName: priv.fileName ?? pub.fileName,
        mimeType: priv.mimeType ?? pub.mimeType,
        fileSizeBytes: priv.fileSizeBytes ?? pub.fileSizeBytes,
        fileSha256: priv.fileSha256 ?? pub.fileSha256,
        tenantNote: priv.tenantNote ?? pub.tenantNote,
        ocrResult: priv.ocrResult ?? pub.ocrResult,
      };
    });

    const pubIds = new Set(data.submissions.map((s) => s.id));
    for (const priv of adminSubmissions) {
      if (!pubIds.has(priv.id)) {
        merged.push(priv);
      }
    }

    return merged.sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || ''));
  }, [adminSubmissions, data.submissions]);

  const sortedCycles = useMemo(() => sortCyclesDesc(data.cycles), [data.cycles]);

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
      submissions: effectiveSubmissions,
      roundingMode: activeCycle.roundingMode ?? effectiveSettings?.defaultRoundingMode ?? 'smart',
      carriedForwardTenantIds,
    });
  }, [
    activeCycle,
    data.tenants,
    data.billItems,
    data.ledgerTransactions,
    effectiveSubmissions,
    effectiveSettings?.defaultRoundingMode,
    carriedForwardTenantIds,
  ]);

  const pendingReceiptsCount = useMemo(
    () => effectiveSubmissions.filter((s) => s.status === 'PENDING_REVIEW').length,
    [effectiveSubmissions],
  );

  const handleGoogleSignIn = async () => {
    setSigningIn(true);
    setSignInError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      if (err instanceof AuthPopupError) {
        setSignInError({
          message: err.message,
          standaloneUrl: err.standaloneUrl,
        });
      } else {
        setSignInError({
          message: extractErrorMessage(err, 'Google Sign-In could not complete. Please try again.'),
        });
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    setMoreDrawerOpen(false);
    await signOutAdmin();
  };

  const handleJumpToReceipts = (tenantId?: string) => {
    setReceiptTenantFilter(tenantId ?? null);
    switchTab('receipts');
  };

  const handleJumpToMiscAdjust = (tenantId: string) => {
    setPrefillMiscTenantId(tenantId);
    switchTab('bills');
  };

  // ============================================================================
  // AUTH GATE VIEWS
  // ============================================================================

  if (authStatus.state === 'initializing' || authStatus.state === 'verifying') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#FAFAFA] px-4">
        <div className="flex flex-col items-center gap-3 text-center">
          <Loader2 className="h-6 w-6 animate-spin text-zinc-500" />
          <p className="text-xs font-medium text-zinc-500">
            {authStatus.state === 'verifying'
              ? 'Verifying admin permissions...'
              : 'Checking session...'}
          </p>
        </div>
      </div>
    );
  }

  if (authStatus.state === 'signed_out') {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-[#FAFAFA] px-4 py-10">
        <div className="w-full max-w-sm space-y-6 rounded-2xl border border-zinc-200 bg-white p-7">
          <div className="space-y-1.5 text-center">
            <div className="mx-auto flex justify-center">
              <HouseLogo size={42} />
            </div>
            <h1 className="pt-1 text-lg font-semibold tracking-tight text-zinc-900">
              {data.settings?.houseName || 'C-20-24'}
            </h1>
            <p className="text-xs text-zinc-500">
              Admin sign-in to manage monthly bills, deposits, and receipt verification.
            </p>
          </div>

          {signInError && (
            <div
              role="alert"
              className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>{signInError.message}</span>
              </div>
              {signInError.standaloneUrl && (
                <a
                  href={signInError.standaloneUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-rose-900 underline"
                >
                  <span>Open in standalone browser tab</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={signingIn}
            className="inline-flex min-h-[46px] w-full items-center justify-center gap-2.5 rounded-xl bg-zinc-900 px-4 text-sm font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-60"
          >
            {signingIn ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.24-.92 2.29-1.96 2.99v2.48h3.17c1.86-1.71 2.93-4.23 2.93-7.21 0-.42-.04-.84-.23-1.24Z"
                />
                <path
                  fill="currentColor"
                  d="M12.17 22c2.65 0 4.88-.88 6.5-2.38l-3.17-2.48c-.88.59-2 .95-3.33.95-2.56 0-4.73-1.73-5.51-4.05H3.39v2.56A9.83 9.83 0 0 0 12.17 22Z"
                />
                <path
                  fill="currentColor"
                  d="M6.66 14.04a5.9 5.9 0 0 1 0-3.79V7.69H3.39a9.84 9.84 0 0 0 0 8.91l3.27-2.56Z"
                />
                <path
                  fill="currentColor"
                  d="M12.17 6.2c1.44 0 2.74.5 3.76 1.47l2.82-2.82C17.04 3.24 14.82 2.3 12.17 2.3a9.83 9.83 0 0 0-8.78 5.39l3.27 2.56c.78-2.32 2.95-4.05 5.51-4.05Z"
                />
              </svg>
            )}
            <span>{signingIn ? 'Signing in...' : 'Sign in with Google'}</span>
          </button>

          <div className="border-t border-zinc-100 pt-4 text-center">
            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 hover:text-zinc-900"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to Public House Overview</span>
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (authStatus.state === 'denied' || authStatus.state === 'error') {
    const isDenied = authStatus.state === 'denied';
    return (
      <main className="flex min-h-dvh items-center justify-center bg-[#FAFAFA] px-4 py-10">
        <div className="w-full max-w-md space-y-5 rounded-2xl border border-zinc-200 bg-white p-7 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-700">
            <ShieldAlert className="h-5 w-5" />
          </div>

          <div className="space-y-1.5">
            <h1 className="text-base font-semibold text-zinc-900">
              {isDenied ? 'Admin Access Denied' : 'Verification Unavailable'}
            </h1>
            <p className="text-xs text-zinc-600">{authStatus.message}</p>
            {authStatus.user.email && (
              <p className="pt-1 font-mono text-xs text-zinc-500">
                Signed in as {authStatus.user.email}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            {!isDenied && (
              <button
                type="button"
                onClick={() => void verifyCurrentUser(authStatus.user)}
                className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-4 text-xs font-medium text-white hover:bg-zinc-800"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Retry
              </button>
            )}
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-4 text-xs font-medium text-zinc-800 hover:bg-zinc-50"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </button>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 hover:text-zinc-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>View Public House Overview</span>
          </button>
        </div>
      </main>
    );
  }

  // ============================================================================
  // VERIFIED ADMIN SHELL (Desktop 220px Sidebar + Mobile 4-Tab Bottom Bar)
  // ============================================================================

  const tabTitles: Record<AdminTab, string> = {
    overview: 'Overview',
    bills: 'Bills & Splits',
    receipts: 'Receipt Verification',
    tenants: 'Tenants',
    deposits: 'Deposits & Move-In',
    settings: 'Settings',
  };

  const primaryNavItems: Array<{
    id: AdminTab;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: number;
  }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'bills', label: 'Bills', icon: Receipt },
    {
      id: 'receipts',
      label: 'Receipts',
      icon: FileCheck2,
      badge: pendingReceiptsCount,
    },
    { id: 'tenants', label: 'Tenants', icon: Users },
    { id: 'deposits', label: 'Deposits', icon: Vault },
  ];

  const isMoreActive =
    activeTab === 'tenants' || activeTab === 'deposits' || activeTab === 'settings';

  return (
    <div className="min-h-dvh bg-[#FAFAFA] md:flex">
      {/* Desktop 220px Left Hairline Sidebar */}
      <aside className="hidden md:flex md:w-[220px] md:shrink-0 md:flex-col md:border-r md:border-zinc-200 md:bg-white md:sticky md:top-0 md:h-dvh">
        <div className="flex items-center gap-2.5 border-b border-zinc-100 px-4 py-4">
          <HouseLogo size={28} />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-tight text-zinc-900">
              {data.settings?.houseName || 'C-20-24'}
            </p>
            <p className="text-[11px] text-zinc-400">Admin Console</p>
          </div>
        </div>

        <nav aria-label="Admin navigation" className="flex-1 space-y-1 p-3">
          {primaryNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => switchTab(item.id)}
                className={`flex min-h-[40px] w-full items-center justify-between rounded-xl px-3 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-zinc-900 text-white'
                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {typeof item.badge === 'number' && item.badge > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-money ${
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom-pinned Settings, Public View, Sign Out */}
        <div className="border-t border-zinc-100 p-3 space-y-1">
          <button
            type="button"
            onClick={() => switchTab('settings')}
            className={`flex min-h-[38px] w-full items-center gap-2.5 rounded-xl px-3 text-xs font-medium transition-colors ${
              activeTab === 'settings'
                ? 'bg-zinc-900 text-white'
                : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
            }`}
          >
            <Settings className="h-4 w-4 shrink-0" />
            <span>Settings</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="flex min-h-[38px] w-full items-center gap-2.5 rounded-xl px-3 text-xs font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900"
          >
            <ExternalLink className="h-4 w-4 shrink-0" />
            <span>View Public House</span>
          </button>

          <button
            type="button"
            onClick={handleSignOut}
            className="flex min-h-[38px] w-full items-center gap-2.5 rounded-xl px-3 text-xs font-medium text-zinc-500 hover:bg-rose-50 hover:text-rose-700"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            <span>Sign Out</span>
          </button>

          {authStatus.email && (
            <p className="truncate px-3 pt-1 text-[10px] text-zinc-400" title={authStatus.email}>
              {authStatus.email}
            </p>
          )}
        </div>
      </aside>

      {/* Main Workspace Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Persistent Top Bar with Month Switcher + "+ New Month" */}
        <header className="sticky top-0 z-30 border-b border-zinc-200 bg-white/90 backdrop-blur-md">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2.5 px-4 py-3 sm:px-6">
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-zinc-400 md:hidden">
                {data.settings?.houseName || 'C-20-24'} · Admin
              </p>
              <h1 className="truncate text-sm font-semibold tracking-tight text-zinc-900 sm:text-base">
                {tabTitles[activeTab]}
              </h1>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {sortedCycles.length > 0 && (
                <div className="relative">
                  <select
                    aria-label="Select billing month"
                    value={activeCycle?.id ?? ''}
                    onChange={(e) => setSelectedCycleId(e.target.value)}
                    className="min-h-[38px] max-w-[140px] appearance-none truncate rounded-lg border border-zinc-200 bg-white py-1.5 pl-3 pr-7 text-xs font-medium text-zinc-900 hover:border-zinc-300 focus:border-zinc-900 focus:outline-none sm:max-w-none sm:pr-8 sm:text-sm"
                  >
                    {sortedCycles.map((cycle) => (
                      <option key={cycle.id} value={cycle.id}>
                        {cycle.label}
                        {cycle.status === 'closed' ? ' (Closed)' : ''}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500 sm:right-2.5" />
                </div>
              )}

              <button
                type="button"
                onClick={() => setNewMonthModalOpen(true)}
                className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-zinc-900 px-3 text-xs font-medium text-white hover:bg-zinc-800 sm:px-3.5"
              >
                <CalendarPlus className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">New</span>
                <span className="hidden sm:inline">New Month</span>
              </button>
            </div>
          </div>
        </header>

        {/* Active Tab Content */}
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-5 sm:px-6 sm:py-6 safe-content-bottom md:pb-10">
          {activeTab === 'overview' && (
            <AdminOverviewTab
              activeCycle={activeCycle}
              allCycles={sortedCycles}
              overview={overview}
              tenants={data.tenants}
              billItems={data.billItems}
              depositTransactions={data.depositTransactions}
              submissions={effectiveSubmissions}
              onJumpToReceipts={handleJumpToReceipts}
              onJumpToMiscAdjust={handleJumpToMiscAdjust}
              onOpenNewMonth={() => setNewMonthModalOpen(true)}
              onCycleDeleted={(deletedId) => {
                const next = sortedCycles.find((c) => c.id !== deletedId);
                setSelectedCycleId(next ? next.id : null);
              }}
            />
          )}

          {activeTab === 'bills' && (
            <AdminBillsTab
              activeCycle={activeCycle}
              settings={effectiveSettings}
              tenants={data.tenants}
              fixedBills={data.fixedBills}
              billItems={data.billItems}
              prefillMiscTenantId={prefillMiscTenantId}
              onClearPrefillMisc={() => setPrefillMiscTenantId(null)}
            />
          )}

          {activeTab === 'receipts' && (
            <AdminReceiptsTab
              activeCycle={activeCycle}
              allCycles={sortedCycles}
              settings={effectiveSettings}
              tenants={data.tenants}
              billItems={data.billItems}
              ledgerTransactions={data.ledgerTransactions}
              depositTransactions={data.depositTransactions}
              submissions={effectiveSubmissions}
              loadingSubmissions={loadingAdminSubmissions}
              onRefreshSubmissions={refreshAdminSubmissions}
              initialTenantFilter={receiptTenantFilter}
              onClearTenantFilter={() => setReceiptTenantFilter(null)}
              initialSubmissionId={initialSubmissionId}
              onClearSubmissionSelection={() => {
                setInitialSubmissionId(null);
                if (typeof window !== 'undefined' && window.location.search.includes('submission=')) {
                  const params = new URLSearchParams(window.location.search);
                  params.delete('submission');
                  const nextSearch = params.toString();
                  window.history.replaceState(
                    {},
                    '',
                    `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}`,
                  );
                }
              }}
            />
          )}

          {activeTab === 'tenants' && (
            <AdminTenantsTab
              adminTenants={adminTenants}
              liveTenants={data.tenants}
              loadingTenants={loadingAdminTenants}
              activeCycle={activeCycle}
              overview={overview}
              settings={effectiveSettings}
              onRefreshAdminTenants={refreshAdminTenants}
            />
          )}

          {activeTab === 'deposits' && (
            <AdminDepositsTab
              tenants={data.tenants}
              depositTransactions={data.depositTransactions}
              settings={effectiveSettings}
              activeCycle={activeCycle}
              allCycles={sortedCycles}
              onSettingsUpdated={(updated) => setAdminSettings(updated)}
            />
          )}

          {activeTab === 'settings' && (
            <AdminSettingsTab
              settings={effectiveSettings}
              onSettingsUpdated={(updated) => setAdminSettings(updated)}
            />
          )}
        </main>
      </div>

      {/* Mobile Fixed 4-Tab Bottom Navigation Bar */}
      <nav
        aria-label="Mobile admin navigation"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-zinc-200 bg-white/95 backdrop-blur-md safe-bottom-nav md:hidden"
      >
        <div className="grid grid-cols-4 gap-1 px-2 pt-1.5">
          <button
            type="button"
            onClick={() => switchTab('overview')}
            className={`flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium ${
              activeTab === 'overview' ? 'text-zinc-900' : 'text-zinc-400'
            }`}
          >
            <LayoutDashboard className="h-4 w-4" />
            <span>Overview</span>
          </button>

          <button
            type="button"
            onClick={() => switchTab('bills')}
            className={`flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium ${
              activeTab === 'bills' ? 'text-zinc-900' : 'text-zinc-400'
            }`}
          >
            <Receipt className="h-4 w-4" />
            <span>Bills</span>
          </button>

          <button
            type="button"
            onClick={() => switchTab('receipts')}
            className={`relative flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium ${
              activeTab === 'receipts' ? 'text-zinc-900' : 'text-zinc-400'
            }`}
          >
            <span className="relative">
              <FileCheck2 className="h-4 w-4" />
              {pendingReceiptsCount > 0 && (
                <span className="absolute -right-3 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-600 px-1 text-[9px] font-bold text-white tabular-money">
                  {pendingReceiptsCount}
                </span>
              )}
            </span>
            <span>Receipts</span>
          </button>

          <button
            type="button"
            onClick={() => setMoreDrawerOpen(true)}
            className={`flex min-h-[48px] flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium ${
              isMoreActive ? 'text-zinc-900' : 'text-zinc-400'
            }`}
          >
            <Menu className="h-4 w-4" />
            <span>More</span>
          </button>
        </div>
      </nav>

      {/* Mobile "More" Drawer (Tenants, Deposits, Settings, Public View, Sign Out) */}
      <ModalSheet
        open={moreDrawerOpen}
        onClose={() => setMoreDrawerOpen(false)}
        title="More Admin Tools"
        subtitle={authStatus.email}
        maxWidthClass="sm:max-w-sm"
      >
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={() => switchTab('tenants')}
            className={`flex min-h-[46px] w-full items-center gap-3 rounded-xl px-3.5 text-sm font-medium ${
              activeTab === 'tenants'
                ? 'bg-zinc-900 text-white'
                : 'text-zinc-800 hover:bg-zinc-100'
            }`}
          >
            <Users className="h-4 w-4" />
            <span>Tenants</span>
          </button>

          <button
            type="button"
            onClick={() => switchTab('deposits')}
            className={`flex min-h-[46px] w-full items-center gap-3 rounded-xl px-3.5 text-sm font-medium ${
              activeTab === 'deposits'
                ? 'bg-zinc-900 text-white'
                : 'text-zinc-800 hover:bg-zinc-100'
            }`}
          >
            <Vault className="h-4 w-4" />
            <span>Deposits &amp; Move-In Rates</span>
          </button>

          <button
            type="button"
            onClick={() => switchTab('settings')}
            className={`flex min-h-[46px] w-full items-center gap-3 rounded-xl px-3.5 text-sm font-medium ${
              activeTab === 'settings'
                ? 'bg-zinc-900 text-white'
                : 'text-zinc-800 hover:bg-zinc-100'
            }`}
          >
            <Settings className="h-4 w-4" />
            <span>House &amp; Payment Settings</span>
          </button>

          <div className="my-2 border-t border-zinc-100" />

          <button
            type="button"
            onClick={() => {
              setMoreDrawerOpen(false);
              onNavigate('/');
            }}
            className="flex min-h-[46px] w-full items-center gap-3 rounded-xl px-3.5 text-sm font-medium text-zinc-700 hover:bg-zinc-100"
          >
            <ExternalLink className="h-4 w-4" />
            <span>View Public House</span>
          </button>

          <button
            type="button"
            onClick={handleSignOut}
            className="flex min-h-[46px] w-full items-center gap-3 rounded-xl px-3.5 text-sm font-medium text-rose-700 hover:bg-rose-50"
          >
            <LogOut className="h-4 w-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </ModalSheet>

      {/* New Month / Rollover Modal */}
      <MonthRolloverModal
        open={newMonthModalOpen}
        onClose={() => setNewMonthModalOpen(false)}
        cycles={sortedCycles}
        tenants={data.tenants}
        fixedBills={data.fixedBills}
        billItems={data.billItems}
        ledgerTransactions={data.ledgerTransactions}
        submissions={effectiveSubmissions}
        settings={effectiveSettings}
        currentCycleId={activeCycle?.id ?? null}
        onCycleCreated={(newId) => setSelectedCycleId(newId)}
      />
    </div>
  );
}
