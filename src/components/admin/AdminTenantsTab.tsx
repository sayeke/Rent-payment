import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  ExternalLink,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  UserMinus,
  Users,
} from 'lucide-react';
import { formatRm } from '../../../shared/money';
import type {
  AdminTenantWithToken,
  BillingCycle,
  CycleOverview,
  HouseSettings,
  Tenant,
} from '../../../shared/types';
import {
  createTenant,
  rotateTenantToken,
  updateTenant,
} from '../../lib/api';
import { ModalSheet } from '../shared/ModalSheet';
import { MoneyText } from '../shared/MoneyText';
import { MoveOutModal } from './MoveOutModal';
import {
  extractErrorMessage,
  formatShortDate,
  parseRmInputToSen,
  senToEditableRm,
  sortTenants,
} from './adminUtils';

export interface AdminTenantsTabProps {
  adminTenants: AdminTenantWithToken[];
  liveTenants: Tenant[];
  loadingTenants: boolean;
  activeCycle: BillingCycle | null;
  overview: CycleOverview | null;
  settings: HouseSettings | null;
  onRefreshAdminTenants: () => Promise<void>;
}

export function AdminTenantsTab({
  adminTenants,
  liveTenants,
  loadingTenants,
  activeCycle,
  overview,
  settings,
  onRefreshAdminTenants,
}: AdminTenantsTabProps) {
  const [statusTab, setStatusTab] = useState<'active' | 'moved_out'>('active');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  // Add / Edit Tenant modal
  const [formOpen, setFormOpen] = useState(false);
  const [editingTenant, setEditingTenant] = useState<AdminTenantWithToken | null>(null);
  const [name, setName] = useState('');
  const [roomLabel, setRoomLabel] = useState('');
  const [baseRentRm, setBaseRentRm] = useState('');
  const [includeInDefaultSplits, setIncludeInDefaultSplits] = useState(true);
  const [isHouseLead, setIsHouseLead] = useState(false);
  const [initialDepositRm, setInitialDepositRm] = useState('');
  const [moveInDate, setMoveInDate] = useState('');
  const [addRentToOpenCycle, setAddRentToOpenCycle] = useState(true);
  const [applyMoveInPackage, setApplyMoveInPackage] = useState(false);
  const [syncOpenCycleRent, setSyncOpenCycleRent] = useState(true);
  const [savingForm, setSavingForm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Move-out modal
  const [moveOutTarget, setMoveOutTarget] = useState<AdminTenantWithToken | null>(null);

  // Merge live real-time tenant fields (e.g. depositBalanceSen) with admin token records
  const mergedTenants = useMemo<AdminTenantWithToken[]>(() => {
    const tokensById: Record<string, { accessToken: string; notes?: string }> = {};
    for (const at of adminTenants) {
      tokensById[at.id] = { accessToken: at.accessToken, notes: at.notes };
    }
    if (liveTenants.length === 0) {
      return sortTenants(adminTenants);
    }
    const merged: AdminTenantWithToken[] = liveTenants.map((t) => ({
      ...t,
      accessToken: tokensById[t.id]?.accessToken ?? '',
      notes: tokensById[t.id]?.notes,
    }));
    // Include any newly created admin tenant not yet arrived in snapshot
    const liveIds = new Set(liveTenants.map((t) => t.id));
    for (const at of adminTenants) {
      if (!liveIds.has(at.id)) merged.push(at);
    }
    return sortTenants(merged);
  }, [adminTenants, liveTenants]);

  const activeList = useMemo(
    () => mergedTenants.filter((t) => t.status === 'active'),
    [mergedTenants],
  );
  const movedOutList = useMemo(
    () => mergedTenants.filter((t) => t.status === 'moved_out'),
    [mergedTenants],
  );
  const visibleList = statusTab === 'active' ? activeList : movedOutList;

  const enabledMoveInItems = useMemo(
    () => (settings?.moveInFeeTemplate ?? []).filter((item) => item.enabled),
    [settings?.moveInFeeTemplate],
  );

  const moveInTotalSen = useMemo(
    () => enabledMoveInItems.reduce((sum, item) => sum + item.amountSen, 0),
    [enabledMoveInItems],
  );

  const openAddModal = () => {
    setEditingTenant(null);
    setName('');
    setRoomLabel('');
    setBaseRentRm('');
    setIncludeInDefaultSplits(true);
    setIsHouseLead(false);
    setInitialDepositRm('');
    setMoveInDate(new Date().toISOString().slice(0, 10));
    setAddRentToOpenCycle(true);
    setApplyMoveInPackage(false);
    setFormError(null);
    setFormOpen(true);
  };

  const openEditModal = (tenant: AdminTenantWithToken) => {
    setEditingTenant(tenant);
    setName(tenant.name);
    setRoomLabel(tenant.roomLabel ?? '');
    setBaseRentRm(senToEditableRm(tenant.baseRentSen));
    setIncludeInDefaultSplits(tenant.includeInDefaultSplits);
    setIsHouseLead(tenant.isHouseLead);
    setMoveInDate(tenant.moveInDate ?? '');
    setSyncOpenCycleRent(true);
    setFormError(null);
    setFormOpen(true);
  };

  const handleSaveTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!name.trim()) {
      setFormError('Enter the tenant name.');
      return;
    }

    const baseRentSen = parseRmInputToSen(baseRentRm || '0', false);
    if (baseRentSen === null || baseRentSen < 0) {
      setFormError('Enter a valid monthly base rent in RM (0 or more).');
      return;
    }

    setSavingForm(true);
    try {
      if (editingTenant) {
        await updateTenant(editingTenant.id, {
          name: name.trim(),
          roomLabel: roomLabel.trim(),
          baseRentSen,
          includeInDefaultSplits,
          isHouseLead,
          moveInDate: moveInDate || null,
          syncOpenCycleRent,
        });
        setToast(`Updated ${name.trim()}.`);
      } else {
        const initDepositSen = initialDepositRm.trim()
          ? parseRmInputToSen(initialDepositRm, false)
          : 0;
        if (initDepositSen === null || initDepositSen < 0) {
          setFormError('Enter a valid initial deposit amount in RM (or leave blank).');
          setSavingForm(false);
          return;
        }

        await createTenant({
          name: name.trim(),
          roomLabel: roomLabel.trim() || undefined,
          baseRentSen,
          includeInDefaultSplits,
          isHouseLead,
          initialDepositSen: initDepositSen > 0 ? initDepositSen : undefined,
          moveInDate: moveInDate || null,
          cycleId: activeCycle?.id,
          addRentToOpenCycle: Boolean(activeCycle && addRentToOpenCycle),
          applyMoveInPackage: Boolean(
            activeCycle && applyMoveInPackage && enabledMoveInItems.length > 0,
          ),
          moveInItems:
            activeCycle && applyMoveInPackage
              ? enabledMoveInItems.map((i) => ({
                  label: i.label,
                  amountSen: i.amountSen,
                  creditsDeposit: i.creditsDeposit,
                }))
              : undefined,
        });
        setToast(`Added ${name.trim()} and generated their personal portal link.`);
      }

      await onRefreshAdminTenants();
      setFormOpen(false);
    } catch (err) {
      setFormError(extractErrorMessage(err, 'Failed to save tenant.'));
    } finally {
      setSavingForm(false);
    }
  };

  const handleCopyLink = async (tenant: AdminTenantWithToken) => {
    if (!tenant.accessToken) return;
    const personalUrl = `${window.location.origin}/t/${tenant.accessToken}`;
    try {
      await navigator.clipboard.writeText(personalUrl);
      setCopiedId(tenant.id);
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === tenant.id ? null : curr));
      }, 2400);
    } catch {
      window.prompt(`Copy personal link for ${tenant.name}:`, personalUrl);
    }
  };

  const handleRotateToken = async (tenant: AdminTenantWithToken) => {
    if (
      !window.confirm(
        `Generate a new personal link for ${tenant.name}? Their old link will stop working immediately.`,
      )
    ) {
      return;
    }
    setBusyId(`rotate-${tenant.id}`);
    setPageError(null);
    try {
      await rotateTenantToken(tenant.id);
      await onRefreshAdminTenants();
      setToast(`Rotated personal link for ${tenant.name}.`);
    } catch (err) {
      setPageError(extractErrorMessage(err, 'Failed to rotate personal link.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleRestoreTenant = async (tenant: AdminTenantWithToken) => {
    if (!window.confirm(`Restore ${tenant.name} to Active housemates?`)) return;
    setBusyId(`restore-${tenant.id}`);
    setPageError(null);
    try {
      await updateTenant(tenant.id, { status: 'active', moveOutDate: null });
      await rotateTenantToken(tenant.id);
      await onRefreshAdminTenants();
      setToast(`Restored ${tenant.name} and generated a fresh personal link.`);
    } catch (err) {
      setPageError(extractErrorMessage(err, 'Failed to restore tenant.'));
    } finally {
      setBusyId(null);
    }
  };

  const moveOutStatement = useMemo(() => {
    if (!moveOutTarget || !overview) return null;
    return overview.statements.find((s) => s.tenantId === moveOutTarget.id) ?? null;
  }, [moveOutTarget, overview]);

  return (
    <div className="space-y-5">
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

      {/* Header Row: Active / Moved-Out tabs + Add Tenant */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-zinc-200 bg-zinc-100/80 p-1">
          <button
            type="button"
            onClick={() => setStatusTab('active')}
            className={`min-h-[36px] rounded-lg px-3.5 text-xs font-medium transition-colors ${
              statusTab === 'active'
                ? 'bg-white text-zinc-900 shadow-xs'
                : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            Active ({activeList.length})
          </button>
          <button
            type="button"
            onClick={() => setStatusTab('moved_out')}
            className={`min-h-[36px] rounded-lg px-3.5 text-xs font-medium transition-colors ${
              statusTab === 'moved_out'
                ? 'bg-white text-zinc-900 shadow-xs'
                : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            Moved-Out ({movedOutList.length})
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void onRefreshAdminTenants()}
            disabled={loadingTenants}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
            title="Refresh personal links"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingTenants ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh Links</span>
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-zinc-900 px-3.5 text-xs font-medium text-white hover:bg-zinc-800"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Tenant</span>
          </button>
        </div>
      </div>

      {/* Tenant Cards */}
      {visibleList.length === 0 ? (
        <div className="rounded-xl border border-zinc-200 bg-white px-6 py-12 text-center">
          <Users className="mx-auto h-8 w-8 text-zinc-300" />
          <p className="mt-3 text-sm font-semibold text-zinc-900">
            {statusTab === 'active' ? 'No active housemates yet' : 'No moved-out tenants'}
          </p>
          <p className="mt-1 text-xs text-zinc-500">
            {statusTab === 'active'
              ? 'Add your housemates to set room rents, deposits, and personal upload links.'
              : 'Archived tenants appear here after move-out settlement.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {visibleList.map((tenant) => {
            const personalUrl = tenant.accessToken
              ? `${window.location.origin}/t/${tenant.accessToken}`
              : '';
            const isCopied = copiedId === tenant.id;
            const isRotating = busyId === `rotate-${tenant.id}`;

            return (
              <article
                key={tenant.id}
                className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-white p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-base font-semibold text-zinc-900">
                          {tenant.name}
                        </h3>
                        {tenant.roomLabel && (
                          <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600">
                            {tenant.roomLabel}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {tenant.isHouseLead && (
                          <span className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[11px] font-medium text-zinc-700">
                            House Lead · Self-Settled
                          </span>
                        )}
                        {tenant.includeInDefaultSplits && tenant.status === 'active' && (
                          <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                            Default Splits
                          </span>
                        )}
                        {tenant.moveInDate && (
                          <span className="text-[11px] text-zinc-400">
                            In {formatShortDate(tenant.moveInDate)}
                          </span>
                        )}
                        {tenant.moveOutDate && (
                          <span className="text-[11px] text-zinc-400">
                            · Out {formatShortDate(tenant.moveOutDate)}
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => openEditModal(tenant)}
                      className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Edit
                    </button>
                  </div>

                  {/* Key Numbers */}
                  <div className="mt-4 grid grid-cols-2 gap-3 rounded-xl border border-zinc-100 bg-zinc-50/70 p-3">
                    <div>
                      <p className="text-[11px] text-zinc-500">Monthly Base Rent</p>
                      <p className="mt-0.5 text-sm font-semibold text-zinc-900 tabular-money">
                        <MoneyText sen={tenant.baseRentSen} />
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-zinc-500">Deposit Held</p>
                      <p className="mt-0.5 text-sm font-semibold text-zinc-900 tabular-money">
                        <MoneyText sen={tenant.depositBalanceSen} />
                      </p>
                    </div>
                  </div>
                </div>

                {/* Personal Link & Lifecycle Actions */}
                <div className="mt-4 space-y-2 border-t border-zinc-100 pt-3">
                  {tenant.status === 'active' ? (
                    <>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleCopyLink(tenant)}
                          disabled={!personalUrl}
                          className={`inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors disabled:opacity-50 ${
                            isCopied
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                              : 'border-zinc-900 bg-zinc-900 text-white hover:bg-zinc-800'
                          }`}
                        >
                          {isCopied ? (
                            <>
                              <Check className="h-3.5 w-3.5" />
                              <span>Copied ✓</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              <span>Copy Personal Link</span>
                            </>
                          )}
                        </button>

                        {personalUrl && (
                          <a
                            href={personalUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900"
                            title={`Open ${tenant.name}'s portal`}
                            aria-label={`Open ${tenant.name}'s portal`}
                          >
                            <ExternalLink className="h-4 w-4" />
                          </a>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => handleRotateToken(tenant)}
                          disabled={isRotating}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50"
                        >
                          {isRotating ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <KeyRound className="h-3.5 w-3.5" />
                          )}
                          <span>Rotate Link</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setMoveOutTarget(tenant)}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-rose-700 hover:bg-rose-50"
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                          <span>Move-Out Settlement</span>
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-zinc-500">Personal link deactivated</span>
                      <button
                        type="button"
                        onClick={() => handleRestoreTenant(tenant)}
                        disabled={busyId === `restore-${tenant.id}`}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                      >
                        {busyId === `restore-${tenant.id}` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5" />
                        )}
                        <span>Restore Active</span>
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Add / Edit Tenant Modal */}
      <ModalSheet
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editingTenant ? `Edit Tenant — ${editingTenant.name}` : 'Add Housemate'}
        subtitle={
          editingTenant
            ? 'Update monthly base rent, split preferences, or room details.'
            : 'Generates a zero-PIN personal receipt upload link automatically.'
        }
        maxWidthClass="sm:max-w-lg"
      >
        <form onSubmit={handleSaveTenant} className="space-y-4">
          {formError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="tenant-name" className="block text-xs font-medium text-zinc-700">
                Name
              </label>
              <input
                id="tenant-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Atie"
                required
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="tenant-room" className="block text-xs font-medium text-zinc-700">
                Room Label (Optional)
              </label>
              <input
                id="tenant-room"
                type="text"
                value={roomLabel}
                onChange={(e) => setRoomLabel(e.target.value)}
                placeholder="e.g. Middle Room"
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="tenant-rent" className="block text-xs font-medium text-zinc-700">
                Monthly Base Rent (RM)
              </label>
              <div className="relative mt-1.5">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-zinc-400">
                  RM
                </span>
                <input
                  id="tenant-rent"
                  type="text"
                  inputMode="decimal"
                  value={baseRentRm}
                  onChange={(e) => setBaseRentRm(e.target.value)}
                  placeholder="400.00"
                  required
                  className="min-h-[42px] w-full rounded-xl border border-zinc-200 pl-9 pr-3 text-sm font-medium tabular-money focus:border-zinc-900 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="tenant-movein" className="block text-xs font-medium text-zinc-700">
                Move-In Date
              </label>
              <input
                id="tenant-movein"
                type="date"
                value={moveInDate}
                onChange={(e) => setMoveInDate(e.target.value)}
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
            </div>
          </div>

          {!editingTenant && (
            <div>
              <label htmlFor="tenant-deposit" className="block text-xs font-medium text-zinc-700">
                Initial Deposit Already Held (RM, Optional)
              </label>
              <div className="relative mt-1.5">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-zinc-400">
                  RM
                </span>
                <input
                  id="tenant-deposit"
                  type="text"
                  inputMode="decimal"
                  value={initialDepositRm}
                  onChange={(e) => setInitialDepositRm(e.target.value)}
                  placeholder="0.00 (leave blank if billing via Move-In Package)"
                  className="min-h-[42px] w-full rounded-xl border border-zinc-200 pl-9 pr-3 text-sm tabular-money focus:border-zinc-900 focus:outline-none"
                />
              </div>
            </div>
          )}

          {/* Split & Role Toggles */}
          <div className="space-y-2.5 rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5">
            <label className="flex cursor-pointer items-start gap-2.5 text-xs text-zinc-800">
              <input
                type="checkbox"
                checked={includeInDefaultSplits}
                onChange={(e) => setIncludeInDefaultSplits(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-zinc-300 accent-zinc-900"
              />
              <span>
                <strong className="font-semibold">Include in default shared splits</strong>
                <span className="block text-[11px] text-zinc-500">
                  Pre-selected when adding new WiFi, Electric, Water, or shared bills.
                </span>
              </span>
            </label>

            <label className="flex cursor-pointer items-start gap-2.5 text-xs text-zinc-800">
              <input
                type="checkbox"
                checked={isHouseLead}
                onChange={(e) => setIsHouseLead(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-zinc-300 accent-zinc-900"
              />
              <span>
                <strong className="font-semibold">House Lead (Self-Settled)</strong>
                <span className="block text-[11px] text-zinc-500">
                  Counts toward bill denominators, but excluded from Unpaid / Outstanding KPIs.
                </span>
              </span>
            </label>
          </div>

          {/* Current Month Integration */}
          {editingTenant ? (
            <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-700">
              <input
                type="checkbox"
                checked={syncOpenCycleRent}
                onChange={(e) => setSyncOpenCycleRent(e.target.checked)}
                className="h-4 w-4 rounded border-zinc-300 accent-zinc-900"
              />
              <span>Also update base rent on open billing month(s)</span>
            </label>
          ) : (
            activeCycle && (
              <div className="space-y-2.5 rounded-xl border border-zinc-200 bg-white p-3.5">
                <p className="text-xs font-semibold text-zinc-900">
                  Setup for {activeCycle.label}
                </p>

                <label className="flex cursor-pointer items-center gap-2.5 text-xs text-zinc-700">
                  <input
                    type="checkbox"
                    checked={addRentToOpenCycle}
                    onChange={(e) => setAddRentToOpenCycle(e.target.checked)}
                    className="h-4 w-4 rounded border-zinc-300 accent-zinc-900"
                  />
                  <span>Add monthly rent line to {activeCycle.label}</span>
                </label>

                {enabledMoveInItems.length > 0 && (
                  <label className="flex cursor-pointer items-start gap-2.5 text-xs text-zinc-700">
                    <input
                      type="checkbox"
                      checked={applyMoveInPackage}
                      onChange={(e) => setApplyMoveInPackage(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-zinc-300 accent-zinc-900"
                    />
                    <span>
                      <strong className="font-semibold text-zinc-900">
                        Apply New Tenant Move-In Package to {activeCycle.label}
                      </strong>
                      <span className="mt-0.5 block text-[11px] text-zinc-500">
                        Adds{' '}
                        {enabledMoveInItems
                          .map((i) => `${i.label} (${formatRm(i.amountSen)})`)
                          .join(' + ')}{' '}
                        = {formatRm(moveInTotalSen)}
                      </span>
                    </span>
                  </label>
                )}
              </div>
            )
          )}

          <div className="flex justify-end gap-2 border-t border-zinc-100 pt-3">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="min-h-[42px] rounded-xl border border-zinc-200 px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingForm}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
            >
              {savingForm && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{savingForm ? 'Saving...' : editingTenant ? 'Save Changes' : 'Add Tenant'}</span>
            </button>
          </div>
        </form>
      </ModalSheet>

      {/* Move-Out Settlement Modal */}
      <MoveOutModal
        open={Boolean(moveOutTarget)}
        onClose={() => setMoveOutTarget(null)}
        tenant={moveOutTarget}
        activeCycle={activeCycle}
        statement={moveOutStatement}
        onSettled={async () => {
          await onRefreshAdminTenants();
          setToast('Move-out settlement completed and tenant archived.');
        }}
      />
    </div>
  );
}
