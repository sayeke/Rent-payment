import type {
  BillItem,
  CycleId,
  DepositTransactionType,
  LedgerTransaction,
  RejectionReasonCode,
} from '../../../shared/types';

export function formatShortDate(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return new Intl.DateTimeFormat('en-MY', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(parsed);
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat('en-MY', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(parsed);
}

export function getRejectionReasonLabel(code?: RejectionReasonCode | null): string {
  switch (code) {
    case 'WRONG_PAYEE':
      return 'Wrong recipient';
    case 'WRONG_AMOUNT':
      return 'Amount mismatch';
    case 'UNREADABLE':
      return 'Receipt unreadable';
    case 'DUPLICATE':
      return 'Duplicate receipt';
    case 'NOT_RECEIVED':
      return 'Payment not received';
    case 'FAILED_TXN':
      return 'Transfer failed or pending';
    case 'OTHER':
      return 'Other reason';
    default:
      return 'Rejected by admin';
  }
}

export function getDepositTransactionTypeLabel(type: DepositTransactionType): string {
  switch (type) {
    case 'MOVE_IN':
      return 'Move-In';
    case 'TOP_UP':
      return 'Top-Up';
    case 'DEDUCTION':
      return 'Deduction';
    case 'REFUND':
      return 'Refund';
    case 'ADJUSTMENT':
      return 'Adjustment';
    default:
      return type;
  }
}

export function getCarriedForwardTenantIds(
  cycleId: CycleId,
  billItems: readonly BillItem[],
  ledgerTransactions: readonly LedgerTransaction[],
): Set<string> {
  const carried = new Set<string>();
  for (const item of billItems) {
    if (item.isCarryOver && item.sourceCycleId === cycleId && item.tenantId) {
      carried.add(item.tenantId);
    }
  }
  for (const tx of ledgerTransactions) {
    if (tx.cycleId === cycleId && tx.type === 'CARRYOVER_SETTLED' && tx.tenantId) {
      carried.add(tx.tenantId);
    }
  }
  return carried;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy execCommand copy fallback.
  }

  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

export function navigateSpa(path: string): void {
  if (typeof window === 'undefined') return;
  if (window.location.pathname === path) return;
  window.history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
