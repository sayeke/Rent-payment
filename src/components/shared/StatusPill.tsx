import type { ReactElement } from 'react';
import type { PaymentSubmissionStatus, StatementStatus } from '../../../shared/types';

export type StatusPillStatus =
  | StatementStatus
  | PaymentSubmissionStatus
  | 'OPEN'
  | 'CLOSED'
  | 'MATCH'
  | 'PARTIAL_TRUNCATED'
  | 'MISMATCH'
  | 'NOT_FOUND';

export interface StatusPillProps {
  status: StatusPillStatus;
  compact?: boolean;
}

interface PillStyle {
  label: string;
  container: string;
  dot: string;
}

const STATUS_STYLES: Record<StatusPillStatus, PillStyle> = {
  // Emerald — Paid / Confirmed / Credit / Match / Open
  PAID: {
    label: 'Paid',
    container: 'bg-[#DCFCE7] text-[#14532D] border-transparent',
    dot: 'bg-[#15803D]',
  },
  OVERPAID: {
    label: 'Credit',
    container: 'bg-[#DCFCE7] text-[#14532D] border-transparent',
    dot: 'bg-[#15803D]',
  },
  CONFIRMED_FULL: {
    label: 'Confirmed',
    container: 'bg-[#DCFCE7] text-[#14532D] border-transparent',
    dot: 'bg-[#15803D]',
  },
  MATCH: {
    label: 'Match',
    container: 'bg-[#DCFCE7] text-[#14532D] border-transparent',
    dot: 'bg-[#15803D]',
  },
  OPEN: {
    label: 'Open',
    container: 'bg-[#DCFCE7] text-[#14532D] border-transparent',
    dot: 'bg-[#15803D]',
  },

  // Amber — Pending Review / Partial / Truncated / Carried Forward
  PENDING_REVIEW: {
    label: 'Pending Review',
    container: 'bg-[#FEF3C7] text-[#92400E] border-transparent',
    dot: 'bg-[#B45309]',
  },
  PARTIAL: {
    label: 'Partial',
    container: 'bg-[#FEF3C7] text-[#92400E] border-transparent',
    dot: 'bg-[#B45309]',
  },
  CONFIRMED_PARTIAL: {
    label: 'Partial Paid',
    container: 'bg-[#FEF3C7] text-[#92400E] border-transparent',
    dot: 'bg-[#B45309]',
  },
  PARTIAL_TRUNCATED: {
    label: 'Partial Match',
    container: 'bg-[#FEF3C7] text-[#92400E] border-transparent',
    dot: 'bg-[#B45309]',
  },
  CARRIED_FORWARD: {
    label: 'Carried Forward',
    container: 'bg-[#FEF3C7] text-[#92400E] border-transparent',
    dot: 'bg-[#B45309]',
  },

  // Neutral — Unpaid / Self-Settled / Closed / Not Found / Reversed
  UNPAID: {
    label: 'Unpaid',
    container: 'bg-[#F3F4F6] text-[#374151] border-transparent',
    dot: 'bg-[#6B7280]',
  },
  SELF_SETTLED: {
    label: 'Self-Settled',
    container: 'bg-[#F3F4F6] text-[#374151] border-transparent',
    dot: 'bg-[#6B7280]',
  },
  CLOSED: {
    label: 'Closed',
    container: 'bg-[#F3F4F6] text-[#374151] border-transparent',
    dot: 'bg-[#6B7280]',
  },
  NOT_FOUND: {
    label: 'Not Found',
    container: 'bg-[#F3F4F6] text-[#374151] border-transparent',
    dot: 'bg-[#6B7280]',
  },
  REVERSED: {
    label: 'Reversed',
    container: 'bg-[#F3F4F6] text-[#374151] border-transparent',
    dot: 'bg-[#6B7280]',
  },

  // Rose — Rejected / Mismatch
  REJECTED: {
    label: 'Rejected',
    container: 'bg-[#FEE2E2] text-[#991B1B] border-transparent',
    dot: 'bg-[#B91C1C]',
  },
  MISMATCH: {
    label: 'Mismatch',
    container: 'bg-[#FEE2E2] text-[#991B1B] border-transparent',
    dot: 'bg-[#B91C1C]',
  },
};

export function StatusPill({ status, compact }: StatusPillProps): ReactElement {
  const style = STATUS_STYLES[status] ?? {
    label: String(status).replace(/_/g, ' '),
    container: 'bg-[#F3F4F6] text-[#374151] border-transparent',
    dot: 'bg-[#6B7280]',
  };

  return (
    <span
      className={`inline-flex flex-none items-center gap-1.5 rounded-full border font-medium leading-none whitespace-nowrap ${
        compact ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1 text-xs'
      } ${style.container}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${style.dot}`} aria-hidden="true" />
      <span>{style.label}</span>
    </span>
  );
}
