import type { ReactElement } from 'react';
import { FileText } from 'lucide-react';
import type { LedgerTransaction, StatementLineItem, TenantStatement } from '../../../shared/types';
import { MoneyText } from '../shared/MoneyText';
import { formatShortDate } from './tenantHelpers';

export interface FileViewTarget {
  fileId: string;
  fileName?: string | null;
  mimeType?: string | null;
}

export interface TenantBreakdownCardProps {
  statement: TenantStatement;
  ledgerTransactions?: LedgerTransaction[];
  onViewBillProof: (file: FileViewTarget) => void;
}

function getLineTag(line: StatementLineItem): string | null {
  if (line.creditsDeposit) return 'Deposit';
  if (line.kind === 'carry_over') return 'Carry-over';
  if (line.kind === 'reimbursement_credit') return 'Upfront credit';
  if (line.kind === 'reimbursement_share') return 'Reimbursement';
  return null;
}

export function TenantBreakdownCard({
  statement,
  ledgerTransactions = [],
  onViewBillProof,
}: TenantBreakdownCardProps): ReactElement {
  const confirmedEntries = ledgerTransactions
    .filter(
      (tx) =>
        tx.cycleId === statement.cycleId &&
        tx.tenantId === statement.tenantId &&
        tx.type !== 'CARRYOVER_SETTLED',
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  return (
    <section className="overflow-hidden rounded-lg border border-[#E8E8E8] bg-white">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[#E8E8E8] px-4 py-3.5">
        <h2 className="text-sm font-semibold tracking-tight text-[#111111]">Itemized Breakdown</h2>
        <span className="text-xs text-[#5F6368] tabular-nums">
          {statement.lines.length} {statement.lines.length === 1 ? 'item' : 'items'}
        </span>
      </div>

      {/* Hairline itemized rows */}
      {statement.lines.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-zinc-500">
          No bill items added for this month yet.
        </div>
      ) : (
        <ul className="divide-y divide-[#E4E4E7]">
          {statement.lines.map((line) => {
            const isCredit = line.amountSen < 0;
            const tag = getLineTag(line);

            return (
              <li
                key={`${line.billItemId}-${line.kind}`}
                className="flex items-start justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium text-[#18181B]">{line.label}</span>
                    {tag ? (
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium leading-none ${
                          isCredit
                            ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]'
                            : 'border-[#E4E4E7] bg-[#F4F4F5] text-zinc-600'
                        }`}
                      >
                        {tag}
                      </span>
                    ) : null}
                  </div>

                  {line.splitDetail ? (
                    <p className="mt-0.5 text-xs text-zinc-500">{line.splitDetail}</p>
                  ) : null}

                  {line.billProofFileId ? (
                    <div className="mt-2">
                      <button
                        type="button"
                        onClick={() =>
                          onViewBillProof({
                            fileId: line.billProofFileId!,
                            fileName: line.billProofName ?? `${line.label} bill`,
                            mimeType: line.billProofMimeType,
                          })
                        }
                        className="inline-flex min-h-[34px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#E4E4E7] bg-[#FAFAFA] px-2.5 text-xs font-medium text-[#18181B] transition-colors hover:bg-[#F4F4F5]"
                      >
                        <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                        <span>View Bill</span>
                      </button>
                    </div>
                  ) : null}
                </div>

                <div className="shrink-0 text-right">
                  <MoneyText
                    sen={line.amountSen}
                    signed={isCredit}
                    className={`text-sm font-semibold ${
                      isCredit ? 'text-[#047857]' : 'text-[#18181B]'
                    }`}
                  />
                  {isCredit ? (
                    <p className="mt-0.5 text-[10px] font-medium text-[#047857]">Credit</p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* Summary & Confirmed Payments Footer */}
      {(() => {
        const showPaymentWaterfall =
          statement.confirmedPaidSen !== 0 || statement.pendingSubmissionCount > 0;
        return (
          <div className="space-y-2 border-t border-[#E4E4E7] bg-[#FAFAFA] px-4 py-3.5 text-xs">
            {showPaymentWaterfall ? (
              <div className="flex items-center justify-between gap-2 text-zinc-600">
                <span>Month Total</span>
                <MoneyText sen={statement.totalDueSen} className="font-medium text-[#18181B]" />
              </div>
            ) : null}

            {statement.confirmedPaidSen !== 0 ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[#047857]">
                  <span>Confirmed Payments</span>
                  <MoneyText sen={-statement.confirmedPaidSen} signed className="font-semibold" />
                </div>

                {confirmedEntries.length > 0 ? (
                  <div className="space-y-1 border-l-2 border-[#A7F3D0] pl-2.5 text-[11px] text-zinc-500">
                    {confirmedEntries.map((tx) => (
                      <div key={tx.id} className="flex items-center justify-between gap-2">
                        <span className="truncate">
                          {formatShortDate(tx.createdAt)}
                          {tx.note ? ` · ${tx.note}` : tx.type === 'MANUAL_PAYMENT' ? ' · Cash / Manual' : tx.type === 'REVERSAL' ? ' · Reversed' : ' · Confirmed'}
                        </span>
                        <MoneyText
                          sen={-tx.amountSen}
                          signed
                          className={tx.amountSen >= 0 ? 'text-[#047857]' : 'text-[#BE123C]'}
                        />
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {statement.pendingSubmissionCount > 0 ? (
              <div className="flex items-center justify-between gap-2 text-[#B45309]">
                <span>Pending Review (not deducted yet)</span>
                <span className="font-medium tabular-nums">
                  {statement.pendingReviewSen > 0 ? (
                    <MoneyText sen={statement.pendingReviewSen} />
                  ) : (
                    `${statement.pendingSubmissionCount} receipt`
                  )}
                </span>
              </div>
            ) : null}

            <div
              className={`flex items-baseline justify-between gap-2 ${
                showPaymentWaterfall ? 'border-t border-[#E8E8E8] pt-2.5' : ''
              }`}
            >
              <span className="text-sm font-semibold text-[#111111]">
                {statement.isHouseLead
                  ? 'Admin Share'
                  : statement.balanceSen < 0
                    ? 'Overpayment Credit'
                    : showPaymentWaterfall
                      ? 'Remaining Due'
                      : 'Total Due'}
              </span>
              <MoneyText
                sen={
                  statement.isHouseLead
                    ? statement.totalDueSen
                    : statement.balanceSen < 0
                      ? Math.abs(statement.balanceSen)
                      : statement.balanceSen
                }
                className={`text-base font-semibold ${
                  statement.isHouseLead
                    ? 'text-[#18181B]'
                    : statement.balanceSen <= 0
                      ? 'text-[#047857]'
                      : 'text-[#18181B]'
                }`}
              />
            </div>
          </div>
        );
      })()}
    </section>
  );
}
