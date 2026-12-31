import { formatCompactRm, formatRm } from './money';
import { roundShareSen } from './rounding';
import type {
  BillItem,
  CycleId,
  CycleOverview,
  LedgerTransaction,
  MoveOutDeductionItem,
  MoveOutSettlementDirection,
  MoveOutSettlementInput,
  MoveOutSettlementResult,
  PaymentSubmission,
  RolloverCandidate,
  RoundingMode,
  Sen,
  StatementLineItem,
  StatementLineKind,
  StatementStatus,
  Tenant,
  TenantStatement,
} from './types';

function normalizeZero(value: number): Sen {
  return Object.is(value, -0) ? 0 : value;
}

function uniqueIds(ids: readonly string[] | undefined): string[] {
  if (!ids || ids.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function hasOwn(obj: Record<string, Sen> | undefined, key: string): obj is Record<string, Sen> {
  return Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key) && Number.isFinite(obj[key]));
}

/**
 * Splits `totalAmountSen` equally across `participantIds` using `roundingMode` (default `'smart'`),
 * honoring any per-tenant `manualOverrides`.
 */
export function calculateEqualSplit(
  totalAmountSen: Sen,
  participantIds: readonly string[],
  roundingMode: RoundingMode = 'smart',
  manualOverrides?: Record<string, Sen>,
): Record<string, Sen> {
  const participants = uniqueIds(participantIds);
  const shares: Record<string, Sen> = {};

  if (participants.length > 0) {
    const rawShare = totalAmountSen / participants.length;
    const defaultShare = roundShareSen(rawShare, roundingMode);

    for (const tenantId of participants) {
      if (hasOwn(manualOverrides, tenantId)) {
        shares[tenantId] = normalizeZero(Math.round(manualOverrides[tenantId]));
      } else {
        shares[tenantId] = defaultShare;
      }
    }
  }

  if (manualOverrides) {
    for (const [tenantId, overrideSen] of Object.entries(manualOverrides)) {
      if (Number.isFinite(overrideSen) && !Object.prototype.hasOwnProperty.call(shares, tenantId)) {
        shares[tenantId] = normalizeZero(Math.round(overrideSen));
      }
    }
  }

  return shares;
}

/**
 * Splits an upfront housemate purchase (e.g. TV delivery paid upfront by one housemate):
 * - Every participant in `participantIds` owes `+share` (`roundShareSen(total / count, mode)`).
 * - If `paidByTenantId` is in `participantIds`, their net line is `share - totalAmountSen` (negative credit).
 * - If `paidByTenantId` is NOT in `participantIds`, their net line is `-totalAmountSen` (full credit).
 * - Explicit entries in `manualOverrides` override that tenant's computed net line.
 */
export function calculateReimbursementSplit(
  totalAmountSen: Sen,
  participantIds: readonly string[],
  paidByTenantId: string,
  roundingMode: RoundingMode = 'smart',
  manualOverrides?: Record<string, Sen>,
): Record<string, Sen> {
  const participants = uniqueIds(participantIds);
  const intTotal = normalizeZero(Math.round(totalAmountSen));
  const shares: Record<string, Sen> = {};

  const payerInParticipants = Boolean(paidByTenantId && participants.includes(paidByTenantId));

  if (participants.length > 0) {
    const rawShare = intTotal / participants.length;
    const perPersonShare = roundShareSen(rawShare, roundingMode);

    for (const tenantId of participants) {
      if (tenantId === paidByTenantId) {
        shares[tenantId] = normalizeZero(perPersonShare - intTotal);
      } else {
        shares[tenantId] = perPersonShare;
      }
    }
  }

  if (paidByTenantId && !payerInParticipants) {
    shares[paidByTenantId] = normalizeZero(-intTotal);
  }

  if (manualOverrides) {
    for (const [tenantId, overrideSen] of Object.entries(manualOverrides)) {
      if (Number.isFinite(overrideSen)) {
        shares[tenantId] = normalizeZero(Math.round(overrideSen));
      }
    }
  }

  return shares;
}

/**
 * Computes the signed per-tenant share map (`tenantId -> sen`) for any `BillItem`.
 */
export function computeBillShares(
  billItem: BillItem,
  cycleRoundingMode: RoundingMode = 'smart',
): Record<string, Sen> {
  const effectiveMode = billItem.roundingMode ?? cycleRoundingMode;

  if (billItem.type === 'rent') {
    if (billItem.tenantId) {
      const amount = hasOwn(billItem.manualOverrides, billItem.tenantId)
        ? Math.round(billItem.manualOverrides[billItem.tenantId])
        : Math.round(billItem.totalAmountSen);
      return { [billItem.tenantId]: normalizeZero(amount) };
    }

    if (billItem.manualOverrides && Object.keys(billItem.manualOverrides).length > 0) {
      const out: Record<string, Sen> = {};
      for (const [tenantId, amount] of Object.entries(billItem.manualOverrides)) {
        if (Number.isFinite(amount)) {
          out[tenantId] = normalizeZero(Math.round(amount));
        }
      }
      return out;
    }

    if (billItem.participantIds.length > 0) {
      return calculateEqualSplit(billItem.totalAmountSen, billItem.participantIds, effectiveMode);
    }

    return {};
  }

  if (billItem.type === 'fixed_shared' || billItem.type === 'variable_shared') {
    return calculateEqualSplit(
      billItem.totalAmountSen,
      billItem.participantIds,
      effectiveMode,
      billItem.manualOverrides,
    );
  }

  // billItem.type === 'misc'
  const resolvedMiscMode =
    billItem.splitMode ??
    (billItem.paidByTenantId
      ? 'reimbursement'
      : billItem.tenantId && billItem.participantIds.length === 0
        ? 'individual'
        : 'equal');

  if (resolvedMiscMode === 'reimbursement' && billItem.paidByTenantId) {
    return calculateReimbursementSplit(
      billItem.totalAmountSen,
      billItem.participantIds,
      billItem.paidByTenantId,
      effectiveMode,
      billItem.manualOverrides,
    );
  }

  if (resolvedMiscMode === 'individual') {
    const targetTenantId = billItem.tenantId ?? billItem.participantIds[0];
    if (targetTenantId) {
      const amount = hasOwn(billItem.manualOverrides, targetTenantId)
        ? Math.round(billItem.manualOverrides[targetTenantId])
        : Math.round(billItem.totalAmountSen);
      return { [targetTenantId]: normalizeZero(amount) };
    }
    if (billItem.manualOverrides) {
      const out: Record<string, Sen> = {};
      for (const [tenantId, amount] of Object.entries(billItem.manualOverrides)) {
        if (Number.isFinite(amount)) {
          out[tenantId] = normalizeZero(Math.round(amount));
        }
      }
      return out;
    }
    return {};
  }

  return calculateEqualSplit(
    billItem.totalAmountSen,
    billItem.participantIds,
    effectiveMode,
    billItem.manualOverrides,
  );
}

/**
 * Formats a tenant's statement lines into Aryan's concise WhatsApp-style equation:
 * e.g. `100 (Previous balance) + 16.5 (main door+locker) - 6.6 (adjustment) + 400 (rent) + 20.8 (electric) + 35 (wifi)`
 */
export function formatStatementFormula(lines: readonly StatementLineItem[]): string {
  if (lines.length === 0) return '0';

  return lines
    .map((line, index) => {
      const absText = formatCompactRm(Math.abs(line.amountSen), {
        showCurrency: false,
        thousandsSeparator: false,
      });
      const labelPart = line.label.trim() ? ` (${line.label.trim()})` : '';

      if (index === 0) {
        return line.amountSen < 0 ? `-${absText}${labelPart}` : `${absText}${labelPart}`;
      }
      return line.amountSen < 0 ? `- ${absText}${labelPart}` : `+ ${absText}${labelPart}`;
    })
    .join(' ');
}

export interface ComputeTenantStatementParams {
  cycleId: CycleId;
  tenant: Tenant;
  billItems: readonly BillItem[];
  ledgerTransactions?: readonly LedgerTransaction[];
  submissions?: readonly PaymentSubmission[];
  roundingMode?: RoundingMode;
  isCarriedForward?: boolean;
  /** Optional map of tenantId -> display name to annotate upfront reimbursements. */
  tenantNamesById?: Record<string, string>;
}

function resolveLineKind(billItem: BillItem, tenantId: string): StatementLineKind {
  if (billItem.isCarryOver) return 'carry_over';
  if (billItem.creditsDeposit) return 'move_in_fee';
  if (billItem.type === 'rent') return 'rent';
  if (billItem.type === 'fixed_shared') return 'fixed_shared';
  if (billItem.type === 'variable_shared') return 'variable_shared';

  const miscMode =
    billItem.splitMode ??
    (billItem.paidByTenantId
      ? 'reimbursement'
      : billItem.tenantId && billItem.participantIds.length === 0
        ? 'individual'
        : 'equal');

  if (miscMode === 'reimbursement' && billItem.paidByTenantId) {
    return billItem.paidByTenantId === tenantId ? 'reimbursement_credit' : 'reimbursement_share';
  }
  if (miscMode === 'individual') return 'misc_individual';
  return 'misc_shared';
}

function buildSplitDetail(
  billItem: BillItem,
  tenantId: string,
  kind: StatementLineKind,
  isOverridden: boolean,
  effectiveMode: RoundingMode,
  tenantNamesById?: Record<string, string>,
): string | undefined {
  if (isOverridden) {
    return 'Manual override';
  }

  const participants = uniqueIds(billItem.participantIds);

  if (kind === 'fixed_shared' || kind === 'variable_shared' || kind === 'misc_shared') {
    if (participants.length > 0) {
      return `${formatRm(billItem.totalAmountSen)} ÷ ${participants.length}`;
    }
    return undefined;
  }

  if (kind === 'reimbursement_credit') {
    if (participants.includes(tenantId) && participants.length > 0) {
      const ownShare = roundShareSen(billItem.totalAmountSen / participants.length, effectiveMode);
      return `Paid ${formatRm(billItem.totalAmountSen)} upfront (own share ${formatRm(ownShare)})`;
    }
    return `Paid ${formatRm(billItem.totalAmountSen)} upfront for ${participants.length} housemate${participants.length === 1 ? '' : 's'}`;
  }

  if (kind === 'reimbursement_share') {
    const payerName =
      (billItem.paidByTenantId && tenantNamesById?.[billItem.paidByTenantId]) || 'housemate';
    return `${formatRm(billItem.totalAmountSen)} ÷ ${participants.length} (paid by ${payerName})`;
  }

  return undefined;
}

/**
 * Computes a single tenant's itemized monthly statement, totals, confirmed payments,
 * pending review info (strictly non-deducting), remaining balance, and derived status.
 */
export function computeTenantStatement(params: ComputeTenantStatementParams): TenantStatement {
  const {
    cycleId,
    tenant,
    billItems,
    ledgerTransactions = [],
    submissions = [],
    roundingMode = 'smart',
    isCarriedForward = false,
    tenantNamesById,
  } = params;

  const sortedItems = [...billItems]
    .filter((item) => item.cycleId === cycleId)
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const lines: StatementLineItem[] = [];

  for (const item of sortedItems) {
    const shares = computeBillShares(item, roundingMode);
    if (!Object.prototype.hasOwnProperty.call(shares, tenant.id)) {
      continue;
    }

    const amountSen = normalizeZero(shares[tenant.id]);
    if (amountSen === 0) {
      continue;
    }

    const kind = resolveLineKind(item, tenant.id);
    const isMultiTenantRentTable = item.type === 'rent' && !item.tenantId;
    const isOverridden = !isMultiTenantRentTable && hasOwn(item.manualOverrides, tenant.id);
    const effectiveMode = item.roundingMode ?? roundingMode;
    const participants = uniqueIds(item.participantIds);

    lines.push({
      billItemId: item.id,
      type: item.type,
      kind,
      label: item.label,
      amountSen,
      splitDetail: buildSplitDetail(
        item,
        tenant.id,
        kind,
        isOverridden,
        effectiveMode,
        tenantNamesById,
      ),
      isOverridden,
      totalBillSen:
        kind === 'fixed_shared' ||
        kind === 'variable_shared' ||
        kind === 'misc_shared' ||
        kind === 'reimbursement_share' ||
        kind === 'reimbursement_credit'
          ? item.totalAmountSen
          : undefined,
      participantCount: participants.length > 0 ? participants.length : undefined,
      paidByTenantId: item.paidByTenantId ?? null,
      billProofFileId: item.billProofFileId ?? null,
      billProofName: item.billProofName ?? null,
      billProofMimeType: item.billProofMimeType ?? null,
      creditsDeposit: item.creditsDeposit,
    });
  }

  let chargesTotalSen = 0;
  let creditsTotalSen = 0;
  for (const line of lines) {
    if (line.amountSen > 0) {
      chargesTotalSen += line.amountSen;
    } else if (line.amountSen < 0) {
      creditsTotalSen += line.amountSen;
    }
  }
  const totalDueSen = normalizeZero(chargesTotalSen + creditsTotalSen);

  let confirmedPaidSen = 0;
  let hasCarryOverSettledTx = false;
  for (const tx of ledgerTransactions) {
    if (tx.cycleId === cycleId && tx.tenantId === tenant.id) {
      if (tx.type === 'CARRYOVER_SETTLED') {
        hasCarryOverSettledTx = true;
        continue;
      }
      confirmedPaidSen += Math.round(tx.amountSen);
    }
  }
  confirmedPaidSen = normalizeZero(confirmedPaidSen);
  const effectiveCarriedForward = isCarriedForward || hasCarryOverSettledTx;

  let pendingSubmissionCount = 0;
  let pendingReviewSen = 0;
  for (const sub of submissions) {
    if (sub.cycleId === cycleId && sub.tenantId === tenant.id && sub.status === 'PENDING_REVIEW') {
      pendingSubmissionCount += 1;
      const estimatedSen = sub.declaredAmountSen ?? sub.ocrResult?.amountSen ?? 0;
      if (Number.isFinite(estimatedSen) && estimatedSen > 0) {
        pendingReviewSen += Math.round(estimatedSen);
      }
    }
  }

  // OCR submissions in PENDING_REVIEW NEVER reduce balanceSen; only confirmed ledger transactions do.
  const balanceSen = normalizeZero(totalDueSen - confirmedPaidSen);

  let status: StatementStatus;
  if (tenant.isHouseLead) {
    status = 'SELF_SETTLED';
  } else if (effectiveCarriedForward) {
    status = 'CARRIED_FORWARD';
  } else if (balanceSen === 0) {
    status = 'PAID';
  } else if (balanceSen < 0) {
    status = 'OVERPAID';
  } else if (pendingSubmissionCount > 0) {
    status = 'PENDING_REVIEW';
  } else if (confirmedPaidSen > 0) {
    status = 'PARTIAL';
  } else {
    status = 'UNPAID';
  }

  return {
    cycleId,
    tenantId: tenant.id,
    tenantName: tenant.name,
    isHouseLead: tenant.isHouseLead,
    lines,
    chargesTotalSen: normalizeZero(chargesTotalSen),
    creditsTotalSen: normalizeZero(creditsTotalSen),
    totalDueSen,
    confirmedPaidSen,
    pendingReviewSen: normalizeZero(pendingReviewSen),
    pendingSubmissionCount,
    balanceSen,
    status,
    formulaString: formatStatementFormula(lines),
    isCarriedForward: effectiveCarriedForward,
  };
}

export interface ComputeCycleOverviewParams {
  cycleId: CycleId;
  tenants: readonly Tenant[];
  billItems: readonly BillItem[];
  ledgerTransactions?: readonly LedgerTransaction[];
  submissions?: readonly PaymentSubmission[];
  roundingMode?: RoundingMode;
  carriedForwardTenantIds?: ReadonlySet<string> | readonly string[];
}

/**
 * Computes all tenant statements and house-level KPI totals for a billing cycle.
 * House Lead (`isHouseLead: true` / `SELF_SETTLED`) is excluded from collectible/outstanding KPIs
 * while still participating in shared bill denominators.
 */
export function computeCycleOverview(params: ComputeCycleOverviewParams): CycleOverview {
  const {
    cycleId,
    tenants,
    billItems,
    ledgerTransactions = [],
    submissions = [],
    roundingMode = 'smart',
    carriedForwardTenantIds,
  } = params;

  const carriedSet =
    carriedForwardTenantIds instanceof Set
      ? carriedForwardTenantIds
      : new Set(carriedForwardTenantIds ?? []);

  const cycleBills = billItems.filter((item) => item.cycleId === cycleId);
  const tenantNamesById: Record<string, string> = {};
  for (const t of tenants) {
    tenantNamesById[t.id] = t.name;
  }

  const sortedTenants = [...tenants].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.name.localeCompare(b.name);
  });

  const statements: TenantStatement[] = [];
  for (const tenant of sortedTenants) {
    const stmt = computeTenantStatement({
      cycleId,
      tenant,
      billItems: cycleBills,
      ledgerTransactions,
      submissions,
      roundingMode,
      isCarriedForward: carriedSet.has(tenant.id),
      tenantNamesById,
    });

    const hasActivity =
      stmt.lines.length > 0 || stmt.confirmedPaidSen !== 0 || stmt.pendingSubmissionCount > 0;
    if (tenant.status === 'active' || hasActivity) {
      statements.push(stmt);
    }
  }

  let collectibleExpectedSen = 0;
  let collectiblePaidSen = 0;
  let totalOutstandingSen = 0;
  let totalOverpaymentCreditsSen = 0;
  let pendingReviewCount = 0;
  let pendingReviewAmountSen = 0;
  let paidTenantCount = 0;
  let totalBillableTenantCount = 0;

  for (const stmt of statements) {
    if (stmt.isHouseLead) {
      continue;
    }

    totalBillableTenantCount += 1;
    if (stmt.totalDueSen > 0) {
      collectibleExpectedSen += stmt.totalDueSen;
    }
    collectiblePaidSen += stmt.confirmedPaidSen;

    if (stmt.status !== 'CARRIED_FORWARD') {
      if (stmt.balanceSen > 0) {
        totalOutstandingSen += stmt.balanceSen;
      } else if (stmt.balanceSen < 0) {
        totalOverpaymentCreditsSen += Math.abs(stmt.balanceSen);
      }
    }

    pendingReviewCount += stmt.pendingSubmissionCount;
    pendingReviewAmountSen += stmt.pendingReviewSen;

    if (stmt.status === 'PAID' || stmt.status === 'OVERPAID') {
      paidTenantCount += 1;
    }
  }

  let houseTotalExpensesSen = 0;
  for (const item of cycleBills) {
    if (item.isCarryOver) continue;
    if (item.type === 'rent' && !item.tenantId && item.totalAmountSen === 0 && item.manualOverrides) {
      for (const amount of Object.values(item.manualOverrides)) {
        if (Number.isFinite(amount) && amount > 0) {
          houseTotalExpensesSen += Math.round(amount);
        }
      }
    } else if (item.totalAmountSen > 0) {
      houseTotalExpensesSen += Math.round(item.totalAmountSen);
    }
  }

  return {
    cycleId,
    statements,
    collectibleExpectedSen: normalizeZero(collectibleExpectedSen),
    collectiblePaidSen: normalizeZero(collectiblePaidSen),
    totalOutstandingSen: normalizeZero(totalOutstandingSen),
    totalOverpaymentCreditsSen: normalizeZero(totalOverpaymentCreditsSen),
    pendingReviewCount,
    pendingReviewAmountSen: normalizeZero(pendingReviewAmountSen),
    paidTenantCount,
    totalBillableTenantCount,
    houseTotalExpensesSen: normalizeZero(houseTotalExpensesSen),
  };
}

/**
 * Finds non-house-lead tenants with a non-zero leftover balance (unpaid arrears `> 0`
 * or overpayment credit `< 0`) from a previous billing cycle so Admin can selectively
 * carry them into the next month with checkboxes.
 */
export function computeRolloverCandidates(
  previousStatements: readonly TenantStatement[],
  sourceCycleId: CycleId,
): RolloverCandidate[] {
  const candidates: RolloverCandidate[] = [];

  for (const stmt of previousStatements) {
    if (stmt.isHouseLead) continue;
    if (stmt.status === 'CARRIED_FORWARD' || stmt.isCarriedForward) continue;
    if (stmt.balanceSen === 0) continue;

    const kind = stmt.balanceSen > 0 ? 'ARREARS' : 'CREDIT';
    const suggestedLabel =
      kind === 'ARREARS'
        ? `Previous balance (${sourceCycleId})`
        : `Overpayment credit (${sourceCycleId})`;

    candidates.push({
      tenantId: stmt.tenantId,
      tenantName: stmt.tenantName,
      sourceCycleId,
      balanceSen: stmt.balanceSen,
      kind,
      suggestedLabel,
      selectedByDefault: true,
    });
  }

  return candidates;
}

/**
 * Calculates final move-out deposit settlement:
 * `netRefundSen = heldDepositSen - unpaidBalanceSen - deductionsTotalSen`
 *
 * - `netRefundSen > 0` -> `'REFUND_TO_TENANT'`
 * - `netRefundSen < 0` -> `'TENANT_OWES'` (`Math.abs(netRefundSen)` still owed)
 * - `netRefundSen === 0` -> `'SETTLED_ZERO'`
 */
export function computeMoveOutSettlement(input: MoveOutSettlementInput): MoveOutSettlementResult {
  const heldDepositSen = normalizeZero(Math.round(input.heldDepositSen));
  const unpaidBalanceSen = normalizeZero(Math.round(input.unpaidBalanceSen));

  const normalizedDeductions: MoveOutDeductionItem[] = input.deductions.map((d) => ({
    ...d,
    amountSen: normalizeZero(Math.max(0, Math.round(d.amountSen))),
  }));

  const deductionsTotalSen = normalizeZero(
    normalizedDeductions.reduce((sum, item) => sum + item.amountSen, 0),
  );

  const netRefundSen = normalizeZero(heldDepositSen - unpaidBalanceSen - deductionsTotalSen);

  let direction: MoveOutSettlementDirection;
  if (netRefundSen > 0) {
    direction = 'REFUND_TO_TENANT';
  } else if (netRefundSen < 0) {
    direction = 'TENANT_OWES';
  } else {
    direction = 'SETTLED_ZERO';
  }

  const summaryLines: string[] = [
    `Move-Out Settlement — ${input.tenantName}`,
    `Deposit Held: ${formatRm(heldDepositSen)}`,
  ];

  if (unpaidBalanceSen > 0) {
    summaryLines.push(`Less Unpaid Bills: -${formatRm(unpaidBalanceSen)}`);
  } else if (unpaidBalanceSen < 0) {
    summaryLines.push(`Plus Overpayment Credit: +${formatRm(Math.abs(unpaidBalanceSen))}`);
  } else {
    summaryLines.push(`Unpaid Bills: RM 0.00`);
  }

  for (const ded of normalizedDeductions) {
    if (ded.amountSen > 0) {
      summaryLines.push(`Less ${ded.label}: -${formatRm(ded.amountSen)}`);
    }
  }

  if (direction === 'REFUND_TO_TENANT') {
    summaryLines.push(`Net Refund to ${input.tenantName}: ${formatRm(netRefundSen)}`);
  } else if (direction === 'TENANT_OWES') {
    summaryLines.push(
      `Remaining Amount Owed by ${input.tenantName}: ${formatRm(Math.abs(netRefundSen))}`,
    );
  } else {
    summaryLines.push(`Final Settlement: RM 0.00 (Settled)`);
  }

  return {
    tenantId: input.tenantId,
    tenantName: input.tenantName,
    heldDepositSen,
    unpaidBalanceSen,
    deductionsTotalSen,
    deductions: normalizedDeductions,
    netRefundSen,
    direction,
    summaryText: summaryLines.join('\n'),
  };
}

/**
 * Splits a new tenant's deposit amount equally across existing deposit holders using exact
 * integer division so the distributed shares always sum to `depositAmountSen`.
 * Example: `105000` across `['danish', 'atie', 'aryan']` -> `{ danish: 35000, atie: 35000, aryan: 35000 }`.
 */
export function computeDepositRedistribution(
  depositAmountSen: Sen,
  recipientIds: readonly string[],
): Record<string, Sen> {
  const recipients = uniqueIds(recipientIds);
  const totalSen = normalizeZero(Math.round(depositAmountSen));
  if (recipients.length === 0 || totalSen <= 0) {
    return {};
  }

  const base = Math.floor(totalSen / recipients.length);
  const rem = totalSen % recipients.length;
  const out: Record<string, Sen> = {};

  recipients.forEach((tenantId, index) => {
    out[tenantId] = normalizeZero(base + (index < rem ? 1 : 0));
  });

  return out;
}
