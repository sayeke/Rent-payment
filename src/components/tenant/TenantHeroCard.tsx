import type { ReactElement } from 'react';
import { Calendar, Check, Clock, QrCode, ShieldCheck, Upload } from 'lucide-react';
import { formatRm } from '../../../shared/money';
import type { BillingCycle, Tenant, TenantStatement } from '../../../shared/types';
import { MoneyText } from '../shared/MoneyText';
import { StatusPill } from '../shared/StatusPill';
import { formatShortDate } from './tenantHelpers';

export interface TenantHeroCardProps {
  tenant: Tenant;
  cycle: BillingCycle;
  statement: TenantStatement;
  onOpenUpload: () => void;
  onOpenHowToPay: () => void;
}

type StepVisual = 'done' | 'active_amber' | 'active_ink' | 'upcoming';

function getProgressSteps(statement: TenantStatement): Array<{
  label: string;
  state: StepVisual;
}> {
  const isFullyConfirmed = statement.status === 'PAID' || statement.status === 'OVERPAID';
  const hasUploaded =
    statement.pendingSubmissionCount > 0 || statement.confirmedPaidSen > 0 || isFullyConfirmed;

  const step1: StepVisual = isFullyConfirmed || hasUploaded ? 'done' : 'active_ink';

  let step2: StepVisual = 'upcoming';
  if (isFullyConfirmed) {
    step2 = 'done';
  } else if (statement.pendingSubmissionCount > 0) {
    step2 = 'active_amber';
  } else if (statement.confirmedPaidSen > 0) {
    step2 = 'done';
  }

  let step3: StepVisual = 'upcoming';
  if (isFullyConfirmed) {
    step3 = 'done';
  } else if (statement.confirmedPaidSen > 0 && statement.balanceSen > 0) {
    step3 = 'active_amber';
  }

  return [
    { label: 'Due', state: step1 },
    { label: 'Receipt Uploaded', state: step2 },
    { label: 'Confirmed', state: step3 },
  ];
}

export function TenantHeroCard({
  tenant,
  cycle,
  statement,
  onOpenUpload,
  onOpenHowToPay,
}: TenantHeroCardProps): ReactElement {
  const steps = getProgressSteps(statement);

  if (tenant.isHouseLead) {
    return (
      <section className="rounded-2xl border border-[#E4E4E7] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs text-zinc-500">
            <Calendar className="h-3.5 w-3.5" />
            <span>{cycle.label}</span>
            <span>·</span>
            <span>Due {formatShortDate(cycle.dueDate)}</span>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#F3F4F6] px-2.5 py-1 text-xs font-medium text-[#374151]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#5F6368]" />
            <span>Admin · Self-Settled</span>
          </span>
        </div>

        <div className="mt-4">
          <p className="text-xs font-medium text-[#5F6368]">Your monthly share</p>
          <MoneyText
            sen={statement.totalDueSen}
            mutedPrefix
            className="mt-1 block text-4xl font-semibold tracking-tight text-[#18181B]"
          />
          <p className="mt-2 text-xs text-[#5F6368]">
            Included in shared house bill splits and self-settled directly as admin — no receipt
            upload needed.
          </p>
        </div>
      </section>
    );
  }

  const isSettled = statement.balanceSen === 0;
  const isCredit = statement.balanceSen < 0;
  const isCarriedForward = statement.status === 'CARRIED_FORWARD';

  const heroLabel = isCarriedForward
    ? 'Carried Forward Balance'
    : isCredit
      ? 'Overpayment Credit'
      : isSettled
        ? 'Balance Settled'
        : 'Remaining Balance Due';

  const displayAmountSen = isCredit ? Math.abs(statement.balanceSen) : Math.max(0, statement.balanceSen);

  const hasPaymentActivity =
    statement.pendingSubmissionCount > 0 ||
    statement.confirmedPaidSen > 0 ||
    isSettled ||
    isCredit;

  return (
    <section className="rounded-2xl border border-[#E4E4E7] bg-white p-4 sm:p-5">
      {/* Top cycle meta + StatusPill */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs text-zinc-500">
          <Calendar className="h-3.5 w-3.5" />
          <span>Due {formatShortDate(cycle.dueDate)}</span>
        </div>
        <StatusPill status={statement.status} />
      </div>

      {/* Hero Monetary Figure */}
      <div className="mt-3.5">
        <p className="text-xs font-medium text-[#5F6368]">{heroLabel}</p>
        <div className="mt-1 flex items-baseline gap-2">
          <MoneyText
            sen={displayAmountSen}
            mutedPrefix
            className={`text-4xl font-semibold tracking-tight ${
              isSettled || isCredit ? 'text-[#047857]' : 'text-[#18181B]'
            }`}
          />
        </div>

        {/* Sub-summary only when payment or credit exists (avoids repeating the exact unpaid total) */}
        {statement.confirmedPaidSen > 0 || isCredit ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
            <span>
              Total bill:{' '}
              <MoneyText sen={statement.totalDueSen} className="font-medium text-zinc-700" />
            </span>
            {statement.confirmedPaidSen > 0 ? (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Confirmed paid:{' '}
                  <MoneyText sen={statement.confirmedPaidSen} className="font-medium text-[#047857]" />
                </span>
              </>
            ) : null}
            {isCredit ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-[#047857]">Credit carries to next month</span>
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Pending review calm banner */}
      {statement.pendingSubmissionCount > 0 ? (
        <div className="mt-3.5 flex items-start gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2.5 text-xs text-[#B45309]">
          <Clock className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {statement.pendingSubmissionCount}{' '}
            {statement.pendingSubmissionCount === 1 ? 'receipt' : 'receipts'} waiting for admin
            confirmation
            {statement.pendingReviewSen > 0 ? ` (${formatRm(statement.pendingReviewSen)})` : ''} —
            your balance updates once confirmed.
          </span>
        </div>
      ) : null}

      {isCarriedForward ? (
        <div className="mt-3.5 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2.5 text-xs text-[#B45309]">
          Any unpaid balance from {cycle.label} has been carried forward into the next month&apos;s
          bill.
        </div>
      ) : null}

      {/* 3-Step Payment Progress Tracker — shown only once payment activity starts */}
      {!isCarriedForward && hasPaymentActivity ? (
        <div className="mt-4 border-t border-[#E4E4E7] pt-3.5">
          <ol className="grid grid-cols-3 gap-2" aria-label="Payment progress">
            {steps.map((step, index) => {
              const dotClass =
                step.state === 'done'
                  ? 'border-[#047857] bg-[#047857] text-white'
                  : step.state === 'active_amber'
                    ? 'border-[#B45309] bg-[#FFFBEB] text-[#B45309]'
                    : step.state === 'active_ink'
                      ? 'border-[#18181B] bg-[#18181B] text-white'
                      : 'border-[#E4E4E7] bg-[#F4F4F5] text-zinc-400';

              const labelClass =
                step.state === 'done'
                  ? 'text-[#047857] font-medium'
                  : step.state === 'active_amber'
                    ? 'text-[#B45309] font-medium'
                    : step.state === 'active_ink'
                      ? 'text-[#18181B] font-medium'
                      : 'text-zinc-400';

              return (
                <li key={step.label} className="relative flex flex-col items-center text-center">
                  {index < steps.length - 1 ? (
                    <span
                      aria-hidden="true"
                      className={`absolute top-3 left-1/2 h-px w-full ${
                        step.state === 'done' ? 'bg-[#A7F3D0]' : 'bg-[#E4E4E7]'
                      }`}
                    />
                  ) : null}
                  <span
                    className={`relative z-10 inline-flex h-6 w-6 items-center justify-center rounded-full border text-[11px] font-semibold tabular-nums ${dotClass}`}
                  >
                    {step.state === 'done' ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : step.state === 'active_amber' ? (
                      <Clock className="h-3 w-3" />
                    ) : (
                      index + 1
                    )}
                  </span>
                  <span className={`mt-1.5 text-[11px] leading-tight ${labelClass}`}>
                    {step.label}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}

      {/* Side-by-side Mobile-First CTAs (short zero-wrap labels) */}
      {!isCarriedForward ? (
        <div className="mt-4 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={onOpenUpload}
            className={`inline-flex min-h-[46px] items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-xs font-medium transition-colors sm:text-sm ${
              statement.balanceSen > 0
                ? 'bg-[#18181B] text-white hover:bg-zinc-800'
                : 'border border-[#E4E4E7] bg-white text-[#18181B] hover:bg-[#F4F4F5]'
            }`}
          >
            <Upload className="h-4 w-4 shrink-0" />
            <span>{statement.balanceSen > 0 ? 'Upload Receipt' : 'Add Receipt'}</span>
          </button>

          <button
            type="button"
            onClick={onOpenHowToPay}
            className="inline-flex min-h-[46px] items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#E4E4E7] bg-white px-3 text-xs font-medium text-[#18181B] transition-colors hover:bg-[#F4F4F5] sm:text-sm"
          >
            <QrCode className="h-4 w-4 shrink-0 text-zinc-600" />
            <span>Bank / QR</span>
          </button>
        </div>
      ) : null}
    </section>
  );
}
