import { useState, type ReactElement } from 'react';
import { ChevronDown, ChevronUp, Eye, FileText, ShieldCheck, Users } from 'lucide-react';
import type {
  CycleOverview,
  PaymentSubmission,
  TenantStatement,
} from '../../../shared/types';
import { MoneyText } from '../shared/MoneyText';
import { StatusPill } from '../shared/StatusPill';
import type { FileViewTarget } from './TenantBreakdownCard';
import { formatDateTime, getRejectionReasonLabel } from './tenantHelpers';

export interface HouseVisibilitySectionProps {
  overview: CycleOverview;
  submissions: PaymentSubmission[];
  currentTenantId: string;
  onViewFile: (file: FileViewTarget) => void;
  hideHeader?: boolean;
}

export function HouseVisibilitySection({
  overview,
  submissions,
  currentTenantId,
  onViewFile,
  hideHeader = false,
}: HouseVisibilitySectionProps): ReactElement {
  const [expandedTenantIds, setExpandedTenantIds] = useState<Record<string, boolean>>({});

  const toggleExpand = (tenantId: string) => {
    setExpandedTenantIds((prev) => ({ ...prev, [tenantId]: !prev[tenantId] }));
  };

  const getTenantSubmissions = (stmt: TenantStatement): PaymentSubmission[] =>
    submissions
      .filter((s) => s.cycleId === overview.cycleId && s.tenantId === stmt.tenantId)
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));

  return (
    <section className="space-y-3">
      {/* Section Header */}
      {!hideHeader ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-zinc-500" />
            <h2 className="text-sm font-semibold tracking-tight text-[#18181B]">
              Everyone in the House
            </h2>
          </div>
          <span className="text-xs text-zinc-500 tabular-nums">
            {overview.paidTenantCount} of {overview.totalBillableTenantCount} paid
          </span>
        </div>
      ) : null}

      {/* House Collectible Strip */}
      <div className="grid grid-cols-3 divide-x divide-[#E4E4E7] overflow-hidden rounded-2xl border border-[#E4E4E7] bg-white text-center">
        <div className="px-2.5 py-3">
          <p className="text-[10px] font-medium tracking-wide text-zinc-500 uppercase">Expected</p>
          <MoneyText
            sen={overview.collectibleExpectedSen}
            className="mt-0.5 block text-xs font-semibold text-[#18181B] sm:text-sm"
          />
        </div>
        <div className="px-2.5 py-3">
          <p className="text-[10px] font-medium tracking-wide text-zinc-500 uppercase">Collected</p>
          <MoneyText
            sen={overview.collectiblePaidSen}
            className="mt-0.5 block text-xs font-semibold text-[#047857] sm:text-sm"
          />
        </div>
        <div className="px-2.5 py-3">
          <p className="text-[10px] font-medium tracking-wide text-zinc-500 uppercase">
            Outstanding
          </p>
          <MoneyText
            sen={overview.totalOutstandingSen}
            className={`mt-0.5 block text-xs font-semibold sm:text-sm ${
              overview.totalOutstandingSen > 0 ? 'text-[#18181B]' : 'text-[#047857]'
            }`}
          />
        </div>
      </div>

      {/* Per-housemate cards */}
      <div className="space-y-2.5">
        {overview.statements.map((stmt) => {
          const isMe = stmt.tenantId === currentTenantId;
          const isExpanded = Boolean(expandedTenantIds[stmt.tenantId]);
          const memberSubmissions = getTenantSubmissions(stmt);

          return (
            <article
              key={stmt.tenantId}
              className={`overflow-hidden rounded-2xl border bg-white ${
                isMe ? 'border-zinc-300' : 'border-[#E4E4E7]'
              }`}
            >
              <div className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="text-sm font-semibold text-[#18181B]">{stmt.tenantName}</h3>
                    {isMe ? (
                      <span className="rounded-full border border-[#E4E4E7] bg-[#F4F4F5] px-2 py-0.5 text-[10px] font-semibold text-zinc-700">
                        You
                      </span>
                    ) : null}
                    {stmt.isHouseLead ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[#E4E4E7] bg-[#F4F4F5] px-2 py-0.5 text-[10px] font-medium text-zinc-600">
                        <ShieldCheck className="h-3 w-3" />
                        <span>House Lead</span>
                      </span>
                    ) : null}
                  </div>
                  <StatusPill status={stmt.status} compact />
                </div>

                {/* Compact formula strip */}
                <div className="mt-2.5 rounded-xl bg-[#F4F4F5] px-3 py-2">
                  <p className="font-mono text-[11px] leading-relaxed break-words text-zinc-700">
                    {stmt.formulaString}
                  </p>
                </div>

                {/* Key figures row */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  {stmt.isHouseLead ? (
                    <div className="flex items-center gap-2 text-zinc-500">
                      <span>House share:</span>
                      <MoneyText sen={stmt.totalDueSen} className="font-semibold text-[#18181B]" />
                      <span>· Self-settled</span>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-zinc-500">
                        Total{' '}
                        <MoneyText
                          sen={stmt.totalDueSen}
                          className="font-medium text-[#18181B]"
                        />
                      </span>
                      <span className="text-zinc-500">
                        Paid{' '}
                        <MoneyText
                          sen={stmt.confirmedPaidSen}
                          className="font-medium text-[#047857]"
                        />
                      </span>
                      <span className="text-zinc-500">
                        {stmt.balanceSen < 0 ? 'Credit ' : 'Left '}
                        <MoneyText
                          sen={stmt.balanceSen < 0 ? Math.abs(stmt.balanceSen) : stmt.balanceSen}
                          className={`font-semibold ${
                            stmt.balanceSen <= 0 ? 'text-[#047857]' : 'text-[#18181B]'
                          }`}
                        />
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Expand toggle button */}
              <button
                type="button"
                onClick={() => toggleExpand(stmt.tenantId)}
                aria-expanded={isExpanded}
                className="flex min-h-[44px] w-full items-center justify-between border-t border-[#E4E4E7] bg-[#FAFAFA] px-4 text-xs font-medium text-zinc-600 transition-colors hover:bg-[#F4F4F5] hover:text-[#18181B]"
              >
                <span>
                  {isExpanded
                    ? 'Hide details'
                    : `View items (${stmt.lines.length})${
                        memberSubmissions.length > 0
                          ? ` & receipts (${memberSubmissions.length})`
                          : ''
                      }`}
                </span>
                {isExpanded ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </button>

              {isExpanded ? (
                <div className="space-y-3 border-t border-[#E4E4E7] bg-white px-4 py-3.5">
                  {/* Line items */}
                  <ul className="divide-y divide-[#E4E4E7]">
                    {stmt.lines.map((line) => (
                      <li
                        key={`${line.billItemId}-${line.kind}`}
                        className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0"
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
                              className="mt-1.5 inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-2.5 text-[11px] font-medium text-[#18181B] hover:bg-[#F4F4F5] sm:min-h-[30px] sm:rounded-full"
                            >
                              <FileText className="h-3 w-3 text-zinc-500" />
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

                  {/* Receipts uploaded by this housemate */}
                  {memberSubmissions.length > 0 ? (
                    <div className="border-t border-[#E4E4E7] pt-3">
                      <p className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
                        Uploaded Receipts
                      </p>
                      <ul className="mt-2 space-y-2">
                        {memberSubmissions.map((sub) => {
                          const shownSen =
                            sub.confirmedAmountSen > 0
                              ? sub.confirmedAmountSen
                              : sub.declaredAmountSen ?? sub.ocrResult?.amountSen;
                          const receiptFileId = sub.receiptFileId;
                          return (
                            <li
                              key={sub.id}
                              className="rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] p-2.5 text-xs"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="truncate font-medium text-[#18181B]">
                                    {sub.fileName || 'Payment receipt'}
                                  </p>
                                  <p className="mt-0.5 text-[11px] text-zinc-500">
                                    {formatDateTime(sub.submittedAt)}
                                    {shownSen != null ? ' · ' : ''}
                                    {shownSen != null ? (
                                      <MoneyText sen={shownSen} className="font-medium text-zinc-700" />
                                    ) : null}
                                  </p>
                                </div>
                                <StatusPill status={sub.status} compact />
                              </div>

                              {sub.status === 'REJECTED' ? (
                                <p className="mt-1.5 text-[11px] text-[#BE123C]">
                                  {getRejectionReasonLabel(sub.rejectionReasonCode)}
                                  {sub.rejectionNote ? ` — ${sub.rejectionNote}` : ''}
                                </p>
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
                                  className="mt-2 inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E4E4E7] bg-white px-3 text-xs font-medium text-[#18181B] hover:bg-[#F4F4F5] sm:min-h-[32px]"
                                >
                                  <Eye className="h-3.5 w-3.5 text-zinc-500" />
                                  <span>View Receipt</span>
                                </button>
                              ) : sub.hasReceiptFile === false ? (
                                <p className="mt-1.5 text-[11px] text-zinc-400">
                                  Receipt image archived after confirmation
                                </p>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}
