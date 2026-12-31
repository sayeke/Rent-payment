import { useMemo, useState, type ReactElement } from 'react';
import { AlertCircle, ChevronDown, ChevronUp, Eye, FileText, History } from 'lucide-react';
import { computeTenantStatement } from '../../../shared/calculator';
import type {
  BillItem,
  BillingCycle,
  LedgerTransaction,
  PaymentSubmission,
  Tenant,
} from '../../../shared/types';
import { MoneyText } from '../shared/MoneyText';
import { StatusPill } from '../shared/StatusPill';
import type { FileViewTarget } from './TenantBreakdownCard';
import {
  formatDateTime,
  formatShortDate,
  getCarriedForwardTenantIds,
  getRejectionReasonLabel,
} from './tenantHelpers';

export interface TenantHistoryTabProps {
  tenant: Tenant;
  cycles: BillingCycle[];
  billItems: BillItem[];
  submissions: PaymentSubmission[];
  ledgerTransactions: LedgerTransaction[];
  tenants: Tenant[];
  onViewFile: (file: FileViewTarget) => void;
}

export function TenantHistoryTab({
  tenant,
  cycles,
  billItems,
  submissions,
  ledgerTransactions,
  tenants,
  onViewFile,
}: TenantHistoryTabProps): ReactElement {
  const sortedCycles = useMemo(
    () => [...cycles].sort((a, b) => b.id.localeCompare(a.id)),
    [cycles],
  );

  const [expandedCycleId, setExpandedCycleId] = useState<string | null>(
    () => sortedCycles[0]?.id ?? null,
  );

  const tenantNamesById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const t of tenants) {
      map[t.id] = t.name;
    }
    return map;
  }, [tenants]);

  const cycleEntries = useMemo(() => {
    return sortedCycles.map((cycle) => {
      const carriedIds = getCarriedForwardTenantIds(cycle.id, billItems, ledgerTransactions);
      const statement = computeTenantStatement({
        cycleId: cycle.id,
        tenant,
        billItems,
        ledgerTransactions,
        submissions,
        roundingMode: cycle.roundingMode,
        isCarriedForward: carriedIds.has(tenant.id),
        tenantNamesById,
      });

      const cycleSubmissions = submissions
        .filter((s) => s.cycleId === cycle.id && s.tenantId === tenant.id)
        .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));

      return { cycle, statement, cycleSubmissions };
    });
  }, [billItems, ledgerTransactions, sortedCycles, submissions, tenant, tenantNamesById]);

  if (cycleEntries.length === 0) {
    return (
      <div className="rounded-2xl border border-[#E4E4E7] bg-white px-5 py-10 text-center">
        <History className="mx-auto h-6 w-6 text-zinc-400" />
        <p className="mt-2 text-sm font-medium text-[#18181B]">No billing history yet</p>
        <p className="mt-1 text-xs text-zinc-500">
          Monthly statements and payment receipts will appear here once a billing cycle is created.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between px-0.5">
        <h2 className="text-sm font-semibold tracking-tight text-[#18181B]">Monthly History</h2>
        <span className="text-xs text-zinc-500 tabular-nums">
          {cycleEntries.length} {cycleEntries.length === 1 ? 'month' : 'months'}
        </span>
      </div>

      {cycleEntries.map(({ cycle, statement, cycleSubmissions }) => {
        const isOpen = expandedCycleId === cycle.id;

        return (
          <article
            key={cycle.id}
            className="overflow-hidden rounded-2xl border border-[#E4E4E7] bg-white"
          >
            {/* Accordion header */}
            <button
              type="button"
              onClick={() => setExpandedCycleId(isOpen ? null : cycle.id)}
              aria-expanded={isOpen}
              className="flex min-h-[68px] w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#FAFAFA]"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-[#18181B]">{cycle.label}</span>
                  <StatusPill status={statement.status} compact />
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-zinc-500">
                  <span>Due {formatShortDate(cycle.dueDate)}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Total{' '}
                    <MoneyText sen={statement.totalDueSen} className="font-medium text-zinc-700" />
                  </span>
                  {!statement.isHouseLead ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        Paid{' '}
                        <MoneyText
                          sen={statement.confirmedPaidSen}
                          className="font-medium text-[#047857]"
                        />
                      </span>
                    </>
                  ) : null}
                </div>
              </div>

              <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-500">
                {isOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </span>
            </button>

            {/* Expanded Details */}
            {isOpen ? (
              <div className="border-t border-[#E4E4E7]">
                {/* Formula strip */}
                <div className="border-b border-[#E4E4E7] bg-[#F4F4F5] px-4 py-2.5">
                  <p className="font-mono text-xs leading-relaxed break-words text-zinc-700">
                    {statement.formulaString}
                  </p>
                </div>

                {/* Itemized lines */}
                <div className="px-4 py-3.5">
                  <p className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
                    Breakdown
                  </p>
                  {statement.lines.length === 0 ? (
                    <p className="mt-2 text-xs text-zinc-500">No items billed for this month.</p>
                  ) : (
                    <ul className="mt-2 divide-y divide-[#E4E4E7]">
                      {statement.lines.map((line) => (
                        <li
                          key={`${line.billItemId}-${line.kind}`}
                          className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-medium text-[#18181B]">{line.label}</p>
                            {line.splitDetail ? (
                              <p className="mt-0.5 text-[11px] text-zinc-500">{line.splitDetail}</p>
                            ) : null}
                            {line.billProofFileId ? (
                              <button
                                type="button"
                                onClick={() =>
                                  onViewFile({
                                    fileId: line.billProofFileId!,
                                    fileName: line.billProofName ?? `${line.label} bill`,
                                    mimeType: line.billProofMimeType,
                                  })
                                }
                                className="mt-1.5 inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-3 text-xs font-medium text-[#18181B] hover:bg-[#F4F4F5] sm:min-h-[30px] sm:rounded-full sm:px-2.5"
                              >
                                <FileText className="h-3.5 w-3.5 text-zinc-500" />
                                <span>View Bill</span>
                              </button>
                            ) : null}
                          </div>
                          <MoneyText
                            sen={line.amountSen}
                            signed={line.amountSen < 0}
                            className={`shrink-0 text-xs font-semibold ${
                              line.amountSen < 0 ? 'text-[#047857]' : 'text-[#18181B]'
                            }`}
                          />
                        </li>
                      ))}
                    </ul>
                  )}

                  {/* Summary totals */}
                  <div className="mt-3 space-y-1 border-t border-[#E4E4E7] pt-3 text-xs">
                    <div className="flex items-center justify-between text-zinc-600">
                      <span>Total Bill</span>
                      <MoneyText sen={statement.totalDueSen} className="font-medium text-[#18181B]" />
                    </div>
                    {!statement.isHouseLead ? (
                      <>
                        <div className="flex items-center justify-between text-[#047857]">
                          <span>Confirmed Paid</span>
                          <MoneyText sen={statement.confirmedPaidSen} className="font-medium" />
                        </div>
                        <div className="flex items-center justify-between pt-1 font-semibold text-[#18181B]">
                          <span>
                            {statement.balanceSen < 0 ? 'Overpayment Credit' : 'Remaining Balance'}
                          </span>
                          <MoneyText
                            sen={
                              statement.balanceSen < 0
                                ? Math.abs(statement.balanceSen)
                                : statement.balanceSen
                            }
                            className={statement.balanceSen <= 0 ? 'text-[#047857]' : 'text-[#18181B]'}
                          />
                        </div>
                      </>
                    ) : null}
                  </div>
                </div>

                {/* Receipts submitted for this month */}
                <div className="border-t border-[#E4E4E7] bg-[#FAFAFA] px-4 py-3.5">
                  <p className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
                    Submitted Receipts ({cycleSubmissions.length})
                  </p>
                  {cycleSubmissions.length === 0 ? (
                    <p className="mt-1.5 text-xs text-zinc-500">
                      {statement.isHouseLead
                        ? 'Self-settled house lead month.'
                        : 'No receipts uploaded for this month.'}
                    </p>
                  ) : (
                    <ul className="mt-2 space-y-2">
                      {cycleSubmissions.map((sub) => {
                        const detectedOrDeclared =
                          sub.declaredAmountSen ?? sub.ocrResult?.amountSen;
                        const receiptFileId = sub.receiptFileId;
                        return (
                          <li
                            key={sub.id}
                            className="rounded-xl border border-[#E4E4E7] bg-white p-3 text-xs"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="truncate font-medium text-[#18181B]">
                                  {sub.fileName || 'Payment receipt'}
                                </p>
                                <p className="mt-0.5 text-[11px] text-zinc-500">
                                  Submitted {formatDateTime(sub.submittedAt)}
                                </p>
                              </div>
                              <StatusPill status={sub.status} compact />
                            </div>

                            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-600">
                              {sub.confirmedAmountSen > 0 ? (
                                <span>
                                  Confirmed:{' '}
                                  <MoneyText
                                    sen={sub.confirmedAmountSen}
                                    className="font-semibold text-[#047857]"
                                  />
                                </span>
                              ) : detectedOrDeclared != null ? (
                                <span>
                                  Amount:{' '}
                                  <MoneyText
                                    sen={detectedOrDeclared}
                                    className="font-medium text-[#18181B]"
                                  />
                                </span>
                              ) : null}

                              {sub.ocrResult?.referenceId ? (
                                <span className="font-mono text-zinc-500">
                                  Ref: {sub.ocrResult.referenceId}
                                </span>
                              ) : null}
                            </div>

                            {sub.tenantNote ? (
                              <p className="mt-1.5 text-[11px] text-zinc-500">
                                Your note: “{sub.tenantNote}”
                              </p>
                            ) : null}

                            {sub.status === 'REJECTED' ? (
                              <div className="mt-2 flex items-start gap-2 rounded-lg border border-[#FECDD3] bg-[#FFF1F2] px-2.5 py-2 text-[11px] text-[#BE123C]">
                                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                <div>
                                  <p className="font-semibold">
                                    {getRejectionReasonLabel(sub.rejectionReasonCode)}
                                  </p>
                                  {sub.rejectionNote ? (
                                    <p className="mt-0.5">{sub.rejectionNote}</p>
                                  ) : null}
                                </div>
                              </div>
                            ) : null}

                            {receiptFileId ? (
                              <button
                                type="button"
                                onClick={() =>
                                  onViewFile({
                                    fileId: receiptFileId,
                                    fileName: sub.fileName || 'Payment receipt',
                                    mimeType: sub.mimeType,
                                  })
                                }
                                className="mt-2.5 inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-3 text-xs font-medium text-[#18181B] hover:bg-[#F4F4F5] sm:min-h-[34px]"
                              >
                                <Eye className="h-3.5 w-3.5 text-zinc-500" />
                                <span>View Receipt</span>
                              </button>
                            ) : sub.hasReceiptFile === false ? (
                              <p className="mt-2 text-[11px] text-zinc-400">
                                Receipt file removed after verification
                              </p>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            ) : null}
          </article>
        );
      })}
    </div>
  );
}
