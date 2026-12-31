import { useMemo, type ReactElement } from 'react';
import { Key, ShieldCheck, Users, Vault } from 'lucide-react';
import { formatCompactRm } from '../../../shared/money';
import type { DepositTransaction, HouseSettings, Sen, Tenant } from '../../../shared/types';
import { MoneyText } from '../shared/MoneyText';
import { formatShortDate, getDepositTransactionTypeLabel } from './tenantHelpers';

export interface TenantDepositTabProps {
  tenant: Tenant;
  tenants: Tenant[];
  settings: HouseSettings;
  depositTransactions: DepositTransaction[];
}

export function TenantDepositTab({
  tenant,
  tenants,
  settings,
  depositTransactions,
}: TenantDepositTabProps): ReactElement {
  const myDepositHistory = useMemo(
    () =>
      depositTransactions
        .filter((tx) => tx.tenantId === tenant.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [depositTransactions, tenant.id],
  );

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

  const visibleHouseTenants = useMemo(() => {
    return [...tenants]
      .filter((t) => t.status === 'active' || t.depositBalanceSen !== 0)
      .sort((a, b) => {
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        return a.name.localeCompare(b.name);
      });
  }, [tenants]);

  const houseDepositTotalSen = useMemo(
    () => visibleHouseTenants.reduce((sum, t) => sum + Math.max(0, t.depositBalanceSen), 0),
    [visibleHouseTenants],
  );

  const moveInItems = useMemo(
    () => (settings.moveInFeeTemplate ?? []).filter((item) => item.enabled),
    [settings.moveInFeeTemplate],
  );

  const moveInTotalSen = useMemo(
    () => moveInItems.reduce((sum, item) => sum + item.amountSen, 0),
    [moveInItems],
  );

  return (
    <div className="space-y-4">
      {/* 1. Personal Deposit Vault Hero */}
      <section className="rounded-2xl border border-[#E4E4E7] bg-white p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-zinc-500">
            <Vault className="h-4 w-4 text-zinc-600" />
            <span>Your Deposit Vault</span>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
              tenant.depositBalanceSen > 0
                ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]'
                : 'border-[#E4E4E7] bg-[#F4F4F5] text-zinc-600'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                tenant.depositBalanceSen > 0 ? 'bg-[#047857]' : 'bg-zinc-400'
              }`}
              aria-hidden="true"
            />
            <span>{tenant.depositBalanceSen > 0 ? 'Held' : 'None Held'}</span>
          </span>
        </div>

        <div className="mt-4">
          <MoneyText
            sen={tenant.depositBalanceSen}
            mutedPrefix
            className="block text-4xl font-semibold tracking-tight text-[#18181B]"
          />
          <p className="mt-2 text-xs text-zinc-500">
            {tenant.roomLabel ? `${tenant.roomLabel} · ` : ''}
            {tenant.moveInDate
              ? `Moved in ${formatShortDate(tenant.moveInDate)}`
              : 'Refundable upon move-out after final bill settlement'}
          </p>
        </div>
      </section>

      {/* 2. Personal Deposit Transaction History */}
      <section className="overflow-hidden rounded-2xl border border-[#E4E4E7] bg-white">
        <div className="flex items-center justify-between border-b border-[#E4E4E7] px-4 py-3">
          <h2 className="text-sm font-semibold tracking-tight text-[#18181B]">
            Your Deposit History
          </h2>
          <span className="text-xs text-zinc-500 tabular-nums">{myDepositHistory.length}</span>
        </div>

        {myDepositHistory.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-zinc-500">
            No deposit changes recorded yet. Top-ups, deductions, or move-out refunds will appear
            here.
          </div>
        ) : (
          <ul className="divide-y divide-[#E4E4E7]">
            {myDepositHistory.map((tx) => {
              const isPositive = tx.amountSen >= 0;
              return (
                <li key={tx.id} className="flex items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-[#18181B]">{tx.label}</span>
                      <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[11px] font-medium text-[#374151]">
                        {getDepositTransactionTypeLabel(tx.type)}
                      </span>
                    </div>
                    {tx.payoutCreditSen && tx.payoutCreditSen > 0 && (
                      <p className="mt-0.5 text-xs font-medium text-[#1F6F5C] tabular-money">
                        Gets +<MoneyText sen={tx.payoutCreditSen} />
                        {tx.sourceDepositTotalSen && tx.splitCount
                          ? ` (${formatCompactRm(tx.sourceDepositTotalSen)} ÷ ${tx.splitCount}${tx.sourceTenantName ? ` from ${tx.sourceTenantName}` : ''})`
                          : ''}
                      </p>
                    )}
                    <p className="mt-0.5 text-xs text-[#5F6368]">
                      {formatShortDate(tx.createdAt)}
                      {tx.note ? ` · ${tx.note}` : ''}
                    </p>
                  </div>
                  <MoneyText
                    sen={tx.amountSen}
                    signed
                    className={`shrink-0 text-sm font-semibold ${
                      isPositive ? 'text-[#047857]' : 'text-[#BE123C]'
                    }`}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 3. House Deposit Counter (Everyone Sees Everything) */}
      <section className="overflow-hidden rounded-2xl border border-[#E4E4E7] bg-white">
        <div className="flex items-center justify-between border-b border-[#E4E4E7] px-4 py-3">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-zinc-500" />
            <h2 className="text-sm font-semibold tracking-tight text-[#18181B]">
              House Deposit Counter
            </h2>
          </div>
          <MoneyText sen={houseDepositTotalSen} className="text-xs font-semibold text-zinc-700" />
        </div>

        <ul className="divide-y divide-[#E4E4E7]">
          {visibleHouseTenants.map((member) => {
            const isMe = member.id === tenant.id;
            const payout = payoutByTenantId[member.id];
            return (
              <li
                key={member.id}
                className="flex items-start justify-between gap-3 px-4 py-3 text-sm"
              >
                <div className="min-w-0">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="truncate font-medium text-[#111111]">{member.name}</span>
                    {isMe ? (
                      <span className="rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[11px] font-semibold text-[#374151]">
                        You
                      </span>
                    ) : null}
                    {member.isHouseLead ? (
                      <span className="inline-flex items-center gap-1 rounded bg-[#F3F4F6] px-1.5 py-0.5 text-[11px] font-medium text-[#374151]">
                        <ShieldCheck className="h-3 w-3" />
                        <span>Admin</span>
                      </span>
                    ) : null}
                  </div>
                  {payout && (
                    <p className="mt-0.5 text-xs font-medium text-[#1F6F5C] tabular-money">
                      Gets +<MoneyText sen={payout.totalCreditSen} />
                      {payout.latest.sourceDepositTotalSen && payout.latest.splitCount
                        ? ` (${formatCompactRm(payout.latest.sourceDepositTotalSen)} ÷ ${payout.latest.splitCount}${payout.latest.sourceTenantName ? ` from ${payout.latest.sourceTenantName}` : ''})`
                        : ''}
                    </p>
                  )}
                </div>
                <MoneyText
                  sen={member.depositBalanceSen}
                  className={`shrink-0 font-semibold ${
                    member.depositBalanceSen > 0 ? 'text-[#111111]' : 'text-[#9CA3AF]'
                  }`}
                />
              </li>
            );
          })}
        </ul>
      </section>

      {/* 4. New Tenant Move-In Rates */}
      {moveInItems.length > 0 ? (
        <section className="overflow-hidden rounded-2xl border border-[#E4E4E7] bg-white">
          <div className="flex items-center justify-between border-b border-[#E4E4E7] px-4 py-3">
            <div className="flex items-center gap-2">
              <Key className="h-4 w-4 text-zinc-500" />
              <h2 className="text-sm font-semibold tracking-tight text-[#18181B]">
                New Tenant Move-In Rates
              </h2>
            </div>
            <span className="text-xs text-zinc-500">Standard fees</span>
          </div>

          <ul className="divide-y divide-[#E4E4E7]">
            {moveInItems.map((item) => (
              <li
                key={item.id}
                className="flex items-center justify-between gap-3 px-4 py-3 text-sm"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="font-medium text-[#18181B]">{item.label}</span>
                  {item.creditsDeposit ? (
                    <span className="rounded-full border border-[#A7F3D0] bg-[#ECFDF5] px-2 py-0.5 text-[10px] font-medium text-[#047857]">
                      Credits Deposit
                    </span>
                  ) : null}
                </div>
                <MoneyText sen={item.amountSen} className="shrink-0 font-semibold text-[#18181B]" />
              </li>
            ))}
          </ul>

          <div className="flex items-center justify-between border-t border-[#E4E4E7] bg-[#FAFAFA] px-4 py-3 text-xs">
            <span className="font-semibold text-[#18181B]">Total Move-In Package</span>
            <MoneyText sen={moveInTotalSen} className="text-sm font-semibold text-[#18181B]" />
          </div>
        </section>
      ) : null}
    </div>
  );
}
