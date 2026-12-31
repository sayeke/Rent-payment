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
    container: 'bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]',
    dot: 'bg-[#047857]',
  },
  OVERPAID: {
    label: 'Credit',
    container: 'bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]',
    dot: 'bg-[#047857]',
  },
  CONFIRMED_FULL: {
    label: 'Confirmed',
    container: 'bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]',
    dot: 'bg-[#047857]',
  },
  MATCH: {
    label: 'Match',
    container: 'bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]',
    dot: 'bg-[#047857]',
  },
  OPEN: {
    label: 'Open',
    container: 'bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]',
    dot: 'bg-[#047857]',
  },

  // Amber — Pending Review / Partial / Truncated / Carried Forward
  PENDING_REVIEW: {
    label: 'Pending Review',
    container: 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]',
    dot: 'bg-[#B45309]',
  },
  PARTIAL: {
    label: 'Partial',
    container: 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]',
    dot: 'bg-[#B45309]',
  },
  CONFIRMED_PARTIAL: {
    label: 'Partial Paid',
    container: 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]',
    dot: 'bg-[#B45309]',
  },
  PARTIAL_TRUNCATED: {
    label: 'Partial Match',
    container: 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]',
    dot: 'bg-[#B45309]',
  },
  CARRIED_FORWARD: {
    label: 'Carried Forward',
    container: 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]',
    dot: 'bg-[#B45309]',
  },

  // Neutral Zinc — Unpaid / Self-Settled / Closed / Not Found / Reversed
  UNPAID: {
    label: 'Unpaid',
    container: 'bg-[#F4F4F5] text-[#3F3F46] border-[#E4E4E7]',
    dot: 'bg-[#71717A]',
  },
  SELF_SETTLED: {
    label: 'Self-Settled',
    container: 'bg-[#F4F4F5] text-[#3F3F46] border-[#E4E4E7]',
    dot: 'bg-[#71717A]',
  },
  CLOSED: {
    label: 'Closed',
    container: 'bg-[#F4F4F5] text-[#3F3F46] border-[#E4E4E7]',
    dot: 'bg-[#71717A]',
  },
  NOT_FOUND: {
    label: 'Not Found',
    container: 'bg-[#F4F4F5] text-[#3F3F46] border-[#E4E4E7]',
    dot: 'bg-[#71717A]',
  },
  REVERSED: {
    label: 'Reversed',
    container: 'bg-[#F4F4F5] text-[#3F3F46] border-[#E4E4E7]',
    dot: 'bg-[#71717A]',
  },

  // Rose — Rejected / Mismatch
  REJECTED: {
    label: 'Rejected',
    container: 'bg-[#FFF1F2] text-[#BE123C] border-[#FECDD3]',
    dot: 'bg-[#BE123C]',
  },
  MISMATCH: {
    label: 'Mismatch',
    container: 'bg-[#FFF1F2] text-[#BE123C] border-[#FECDD3]',
    dot: 'bg-[#BE123C]',
  },
};

export function StatusPill({ status, compact }: StatusPillProps): ReactElement {
  const style = STATUS_STYLES[status] ?? {
    label: String(status).replace(/_/g, ' '),
    container: 'bg-[#F4F4F5] text-[#3F3F46] border-[#E4E4E7]',
    dot: 'bg-[#71717A]',
  };

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border font-medium leading-none whitespace-nowrap ${
        compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
      } ${style.container}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${style.dot}`} aria-hidden="true" />
      <span>{style.label}</span>
    </span>
  );
}
