import { formatCompactRm, formatRm, rmToSen } from '../../../shared/money';
import { roundShareSen } from '../../../shared/rounding';
import type {
  BillingCycle,
  CycleId,
  RejectionReasonCode,
  RoundingMode,
  Sen,
  Tenant,
} from '../../../shared/types';

/**
 * Safely parses a Ringgit text input into integer sen, returning `null` if empty or invalid.
 */
export function parseRmInputToSen(raw: string, allowNegative = false): Sen | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const sen = rmToSen(trimmed);
    if (!allowNegative && sen < 0) return null;
    return sen;
  } catch {
    return null;
  }
}

/**
 * Converts integer sen into an editable numeric string (`57230` -> `'572.30'`, `0` -> `'0.00'`).
 */
export function senToEditableRm(sen: Sen): string {
  const intSen = Math.round(sen);
  const sign = intSen < 0 ? '-' : '';
  const abs = Math.abs(intSen);
  const whole = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  return `${sign}${whole}.${cents}`;
}

/**
 * Sorts billing cycles newest-first (`'2026-12'` before `'2026-11'`).
 */
export function sortCyclesDesc(cycles: readonly BillingCycle[]): BillingCycle[] {
  return [...cycles].sort((a, b) => b.id.localeCompare(a.id));
}

/**
 * Picks the best default cycle: newest open cycle, else newest cycle overall.
 */
export function getDefaultCycleId(cycles: readonly BillingCycle[]): CycleId | null {
  const sorted = sortCyclesDesc(cycles);
  if (sorted.length === 0) return null;
  const newestOpen = sorted.find((c) => c.status === 'open');
  return newestOpen ? newestOpen.id : sorted[0].id;
}

/**
 * Sorts tenants consistently by `sortOrder`, then alphabetically by `name`.
 */
export function sortTenants<T extends Tenant>(tenants: readonly T[]): T[] {
  return [...tenants].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Formats an ISO timestamp or YYYY-MM-DD date string cleanly for Malaysia / English display.
 */
export function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat('en-MY', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(parsed);
}

/**
 * Formats an ISO timestamp with short date and 12-hour time.
 */
export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat('en-MY', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(parsed);
}

/**
 * Suggests the next billing cycle ID (`YYYY-MM`), human label (`January 2027`), and due date.
 */
export function suggestNextCycle(
  existingCycles: readonly BillingCycle[],
  dueDayOfMonth = 1,
): { id: CycleId; label: string; dueDate: string } {
  const sorted = sortCyclesDesc(existingCycles);
  let year: number;
  let monthIndex: number; // 0-11

  if (sorted.length > 0 && /^\d{4}-\d{2}$/.test(sorted[0].id)) {
    const [yStr, mStr] = sorted[0].id.split('-');
    const y = Number(yStr);
    const m = Number(mStr); // 1-12
    const nextDate = new Date(Date.UTC(y, m, 1)); // m is already 1-indexed, so UTC(y, m, 1) is next month
    year = nextDate.getUTCFullYear();
    monthIndex = nextDate.getUTCMonth();
  } else {
    const now = new Date();
    year = now.getFullYear();
    monthIndex = now.getMonth();
    // Fresh ledgers start in January 2027 instead of December 2026
    if (year === 2026 && monthIndex === 11) {
      year = 2027;
      monthIndex = 0;
    }
  }

  return buildCycleMetadata(year, monthIndex + 1, dueDayOfMonth);
}

export function buildCycleMetadata(
  year: number,
  month1To12: number,
  dueDayOfMonth = 1,
): { id: CycleId; label: string; dueDate: string } {
  const clampedMonth = Math.max(1, Math.min(12, month1To12));
  const id = `${year}-${String(clampedMonth).padStart(2, '0')}`;
  const labelDate = new Date(Date.UTC(year, clampedMonth - 1, 1));
  const label = new Intl.DateTimeFormat('en-MY', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(labelDate);

  const daysInMonth = new Date(Date.UTC(year, clampedMonth, 0)).getUTCDate();
  const safeDay = Math.max(1, Math.min(daysInMonth, Math.round(dueDayOfMonth || 1)));
  const dueDate = `${id}-${String(safeDay).padStart(2, '0')}`;

  return { id, label, dueDate };
}

/**
 * Describes how a split amount was rounded under the active rounding mode
 * (e.g. `.33 kept` or `RM 20.78 -> RM 20.80`).
 */
export function describeRoundingEffect(
  totalAmountSen: Sen,
  participantCount: number,
  mode: RoundingMode,
): {
  exactSen: Sen;
  roundedSen: Sen;
  wasRounded: boolean;
  hint: string;
} | null {
  if (participantCount <= 0 || totalAmountSen === 0) return null;
  const rawSen = totalAmountSen / participantCount;
  const exactSen = roundShareSen(rawSen, 'exact');
  const roundedSen = roundShareSen(rawSen, mode);
  const wasRounded = exactSen !== roundedSen;

  if (mode === 'exact') {
    return {
      exactSen,
      roundedSen,
      wasRounded: false,
      hint: `Exact split (${formatRm(roundedSen)} / pax)`,
    };
  }

  if (mode === 'round_up_10') {
    return {
      exactSen,
      roundedSen,
      wasRounded,
      hint: wasRounded
        ? `Rounded up: ${formatRm(exactSen)} → ${formatRm(roundedSen)}`
        : `Exact 10 sen (${formatRm(roundedSen)})`,
    };
  }

  // Smart rounding mode
  const rem = Math.abs(exactSen) % 10;
  if (wasRounded) {
    return {
      exactSen,
      roundedSen,
      wasRounded: true,
      hint: `Smart rounded: ${formatRm(exactSen)} → ${formatRm(roundedSen)}`,
    };
  }
  if (rem > 0) {
    return {
      exactSen,
      roundedSen,
      wasRounded: false,
      hint: `Smart kept: .${String(Math.abs(exactSen) % 100).padStart(2, '0')} kept as ${formatCompactRm(roundedSen)}`,
    };
  }
  return {
    exactSen,
    roundedSen,
    wasRounded: false,
    hint: `Even split (${formatCompactRm(roundedSen)} / pax)`,
  };
}

export const REJECTION_REASONS: Array<{ code: RejectionReasonCode; label: string }> = [
  { code: 'WRONG_PAYEE', label: 'Wrong Payee' },
  { code: 'WRONG_AMOUNT', label: 'Wrong Amount' },
  { code: 'UNREADABLE', label: 'Unreadable' },
  { code: 'DUPLICATE', label: 'Duplicate' },
  { code: 'NOT_RECEIVED', label: 'Not Received' },
  { code: 'FAILED_TXN', label: 'Failed Transaction' },
  { code: 'OTHER', label: 'Other' },
];

export function formatRejectionReasonLabel(code?: RejectionReasonCode | null): string {
  if (!code) return 'Rejected';
  return REJECTION_REASONS.find((r) => r.code === code)?.label ?? code;
}

export function extractErrorMessage(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (err instanceof Error && err.message) {
    // Keep messages clean without internal jargon
    return err.message;
  }
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}
