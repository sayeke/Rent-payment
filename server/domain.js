/**
 * Pure Node ESM domain math module mirroring `shared/money.ts`, `shared/rounding.ts`,
 * and `shared/calculator.ts` so `node server.js` runs directly on Node 22/24 without TS transpilation.
 *
 * Conventions:
 * - All monetary values are integer Malaysian sen (RM 572.30 === 57230).
 * - Smart rounding keeps .x0-.x5 as-is (e.g. .33) and rounds .x6-.x9 away from zero to next 10 sen (e.g. .38 -> .40).
 */

function normalizeZero(value) {
  return Object.is(value, -0) ? 0 : value;
}

function formatIntegerWithGrouping(intStr, useGrouping) {
  if (!useGrouping) return intStr;
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function parseDecimalStringToSen(decimalStr) {
  const num = Number(decimalStr);
  if (!Number.isFinite(num)) {
    throw new RangeError(`Invalid numeric Ringgit value: "${decimalStr}"`);
  }

  const fixed = /e/i.test(decimalStr) ? num.toFixed(6) : decimalStr;
  const isNegative = fixed.startsWith('-');
  const unsigned = isNegative ? fixed.slice(1) : fixed;
  const [rawWhole = '0', rawFrac = ''] = unsigned.split('.');

  const wholePart = Number.parseInt(rawWhole || '0', 10);
  const paddedFrac = rawFrac.padEnd(3, '0');
  const firstTwo = Number.parseInt(paddedFrac.slice(0, 2), 10);
  const thirdDigit = Number.parseInt(paddedFrac[2] ?? '0', 10);
  const hasRemainderBeyondThird = /[1-9]/.test(paddedFrac.slice(3));

  let absSen = wholePart * 100 + firstTwo;
  if (thirdDigit > 5 || (thirdDigit === 5 && (hasRemainderBeyondThird || true))) {
    absSen += 1;
  }

  return normalizeZero(isNegative ? -absSen : absSen);
}

export function rmToSen(amount) {
  if (typeof amount === 'number') {
    if (!Number.isFinite(amount)) {
      throw new RangeError(`Invalid Ringgit amount: ${String(amount)}`);
    }
    if (amount === 0) return 0;
    return parseDecimalStringToSen(amount.toPrecision(15));
  }

  if (typeof amount !== 'string') {
    throw new RangeError(`Unsupported Ringgit input type: ${typeof amount}`);
  }

  const trimmed = amount.trim();
  if (!trimmed) {
    throw new RangeError('Ringgit amount string is empty');
  }

  let cleaned = trimmed.replace(/\s+/g, '');
  let sign = 1;

  if (cleaned.startsWith('-')) {
    sign = -1;
    cleaned = cleaned.slice(1);
  } else if (cleaned.startsWith('+')) {
    cleaned = cleaned.slice(1);
  }

  cleaned = cleaned.replace(/^(?:RM|MYR)\.?/i, '');

  if (cleaned.startsWith('-')) {
    sign = -sign;
    cleaned = cleaned.slice(1);
  } else if (cleaned.startsWith('+')) {
    cleaned = cleaned.slice(1);
  }

  if (/^\d+,\d{1,2}$/.test(cleaned) && !cleaned.includes('.')) {
    cleaned = cleaned.replace(',', '.');
  } else {
    cleaned = cleaned.replace(/,/g, '');
  }

  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) {
    throw new RangeError(`Unparseable Ringgit amount: "${amount}"`);
  }

  return normalizeZero(sign * parseDecimalStringToSen(cleaned));
}

export function senToRm(sen) {
  if (!Number.isFinite(sen)) {
    throw new RangeError(`Invalid sen value: ${String(sen)}`);
  }
  return normalizeZero(Math.round(sen) / 100);
}

export function formatRm(sen, options = {}) {
  if (!Number.isFinite(sen)) {
    throw new RangeError(`Invalid sen value: ${String(sen)}`);
  }
  const showCurrency = options?.showCurrency ?? true;
  const thousandsSeparator = options?.thousandsSeparator ?? true;

  const intSen = normalizeZero(Math.round(sen));
  const isNegative = intSen < 0;
  const absSen = Math.abs(intSen);

  const whole = Math.floor(absSen / 100);
  const cents = String(absSen % 100).padStart(2, '0');
  const wholeFormatted = formatIntegerWithGrouping(String(whole), thousandsSeparator);
  const prefix = `${isNegative ? '-' : ''}${showCurrency ? 'RM ' : ''}`;

  return `${prefix}${wholeFormatted}.${cents}`;
}

export function formatCompactRm(sen, options = {}) {
  if (!Number.isFinite(sen)) {
    throw new RangeError(`Invalid sen value: ${String(sen)}`);
  }
  const showCurrency = options?.showCurrency ?? true;
  const thousandsSeparator = options?.thousandsSeparator ?? true;

  const intSen = normalizeZero(Math.round(sen));
  const isNegative = intSen < 0;
  const absSen = Math.abs(intSen);

  const whole = Math.floor(absSen / 100);
  const remSen = absSen % 100;
  const wholeFormatted = formatIntegerWithGrouping(String(whole), thousandsSeparator);

  let numberPart = wholeFormatted;
  if (remSen !== 0) {
    if (remSen % 10 === 0) {
      numberPart = `${wholeFormatted}.${remSen / 10}`;
    } else {
      numberPart = `${wholeFormatted}.${String(remSen).padStart(2, '0')}`;
    }
  }

  const prefix = `${isNegative ? '-' : ''}${showCurrency ? 'RM ' : ''}`;
  return `${prefix}${numberPart}`;
}

export function formatSignedRm(sen, options = {}) {
  if (!Number.isFinite(sen)) {
    throw new RangeError(`Invalid sen value: ${String(sen)}`);
  }
  const compact = options?.compact ?? false;
  const intSen = normalizeZero(Math.round(sen));

  const formatter = compact ? formatCompactRm : formatRm;
  if (intSen === 0) {
    return formatter(0, options);
  }
  if (intSen > 0) {
    return `+${formatter(intSen, options)}`;
  }
  return formatter(intSen, options);
}

// ============================================================================
// Rounding
// ============================================================================

export function roundShareSen(rawSen, mode = 'smart') {
  if (!Number.isFinite(rawSen)) {
    throw new RangeError(`Invalid raw share sen: ${String(rawSen)}`);
  }
  if (rawSen === 0) return 0;

  const sign = rawSen < 0 ? -1 : 1;
  const absRaw = Math.abs(rawSen);

  if (mode === 'round_up_10') {
    const nearestInt = Math.round(absRaw);
    const cleanedAbs = Math.abs(absRaw - nearestInt) < 1e-9 ? nearestInt : absRaw;
    const ceiled = Math.ceil(cleanedAbs / 10) * 10;
    return normalizeZero(sign * ceiled);
  }

  const absExactSen = Math.floor(absRaw + 0.5 + 1e-12);

  if (mode === 'exact') {
    return normalizeZero(sign * absExactSen);
  }

  // 'smart' mode: .x0-.x5 kept, .x6-.x9 rounded away from zero to next 10 sen
  const rem = absExactSen % 10;
  if (rem >= 6) {
    return normalizeZero(sign * (absExactSen + (10 - rem)));
  }
  return normalizeZero(sign * absExactSen);
}

// ============================================================================
// Split & Statement Calculators
// ============================================================================

function uniqueIds(ids) {
  if (!ids || ids.length === 0) return [];
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function hasOwn(obj, key) {
  return Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key) && Number.isFinite(obj[key]));
}

export function calculateEqualSplit(
  totalAmountSen,
  participantIds,
  roundingMode = 'smart',
  manualOverrides,
) {
  const participants = uniqueIds(participantIds);
  const shares = {};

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

export function calculateReimbursementSplit(
  totalAmountSen,
  participantIds,
  paidByTenantId,
  roundingMode = 'smart',
  manualOverrides,
) {
  const participants = uniqueIds(participantIds);
  const intTotal = normalizeZero(Math.round(totalAmountSen));
  const shares = {};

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

export function computeBillShares(billItem, cycleRoundingMode = 'smart') {
  const effectiveMode = billItem.roundingMode ?? cycleRoundingMode;

  if (billItem.type === 'rent') {
    if (billItem.tenantId) {
      const amount = hasOwn(billItem.manualOverrides, billItem.tenantId)
        ? Math.round(billItem.manualOverrides[billItem.tenantId])
        : Math.round(billItem.totalAmountSen);
      return { [billItem.tenantId]: normalizeZero(amount) };
    }

    if (billItem.manualOverrides && Object.keys(billItem.manualOverrides).length > 0) {
      const out = {};
      for (const [tenantId, amount] of Object.entries(billItem.manualOverrides)) {
        if (Number.isFinite(amount)) {
          out[tenantId] = normalizeZero(Math.round(amount));
        }
      }
      return out;
    }

    if (Array.isArray(billItem.participantIds) && billItem.participantIds.length > 0) {
      return calculateEqualSplit(billItem.totalAmountSen, billItem.participantIds, effectiveMode);
    }

    return {};
  }

  if (billItem.type === 'fixed_shared' || billItem.type === 'variable_shared') {
    return calculateEqualSplit(
      billItem.totalAmountSen,
      billItem.participantIds || [],
      effectiveMode,
      billItem.manualOverrides,
    );
  }

  const participants = Array.isArray(billItem.participantIds) ? billItem.participantIds : [];
  const resolvedMiscMode =
    billItem.splitMode ??
    (billItem.paidByTenantId
      ? 'reimbursement'
      : billItem.tenantId && participants.length === 0
        ? 'individual'
        : 'equal');

  if (resolvedMiscMode === 'reimbursement' && billItem.paidByTenantId) {
    return calculateReimbursementSplit(
      billItem.totalAmountSen,
      participants,
      billItem.paidByTenantId,
      effectiveMode,
      billItem.manualOverrides,
    );
  }

  if (resolvedMiscMode === 'individual') {
    const targetTenantId = billItem.tenantId ?? participants[0];
    if (targetTenantId) {
      const amount = hasOwn(billItem.manualOverrides, targetTenantId)
        ? Math.round(billItem.manualOverrides[targetTenantId])
        : Math.round(billItem.totalAmountSen);
      return { [targetTenantId]: normalizeZero(amount) };
    }
    if (billItem.manualOverrides) {
      const out = {};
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
    participants,
    effectiveMode,
    billItem.manualOverrides,
  );
}

export function formatStatementFormula(lines) {
  if (!lines || lines.length === 0) return '0';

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

function resolveLineKind(billItem, tenantId) {
  if (billItem.isCarryOver) return 'carry_over';
  if (billItem.creditsDeposit) return 'move_in_fee';
  if (billItem.type === 'rent') return 'rent';
  if (billItem.type === 'fixed_shared') return 'fixed_shared';
  if (billItem.type === 'variable_shared') return 'variable_shared';

  const participants = Array.isArray(billItem.participantIds) ? billItem.participantIds : [];
  const miscMode =
    billItem.splitMode ??
    (billItem.paidByTenantId
      ? 'reimbursement'
      : billItem.tenantId && participants.length === 0
        ? 'individual'
        : 'equal');

  if (miscMode === 'reimbursement' && billItem.paidByTenantId) {
    return billItem.paidByTenantId === tenantId ? 'reimbursement_credit' : 'reimbursement_share';
  }
  if (miscMode === 'individual') return 'misc_individual';
  return 'misc_shared';
}

function buildSplitDetail(
  billItem,
  tenantId,
  kind,
  isOverridden,
  effectiveMode,
  tenantNamesById,
) {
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

export function computeTenantStatement(params) {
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
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  const lines = [];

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

  const balanceSen = normalizeZero(totalDueSen - confirmedPaidSen);

  let status;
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

export function computeCycleOverview(params) {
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
  const tenantNamesById = {};
  for (const t of tenants) {
    tenantNamesById[t.id] = t.name;
  }

  const sortedTenants = [...tenants].sort((a, b) => {
    if ((a.sortOrder ?? 0) !== (b.sortOrder ?? 0)) {
      return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
    }
    return a.name.localeCompare(b.name);
  });

  const statements = [];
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

export function computeRolloverCandidates(previousStatements, sourceCycleId) {
  const candidates = [];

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

export function computeMoveOutSettlement(input) {
  const heldDepositSen = normalizeZero(Math.round(input.heldDepositSen));
  const unpaidBalanceSen = normalizeZero(Math.round(input.unpaidBalanceSen));

  const normalizedDeductions = (input.deductions || []).map((d) => ({
    ...d,
    amountSen: normalizeZero(Math.max(0, Math.round(d.amountSen))),
  }));

  const deductionsTotalSen = normalizeZero(
    normalizedDeductions.reduce((sum, item) => sum + item.amountSen, 0),
  );

  const netRefundSen = normalizeZero(heldDepositSen - unpaidBalanceSen - deductionsTotalSen);

  let direction;
  if (netRefundSen > 0) {
    direction = 'REFUND_TO_TENANT';
  } else if (netRefundSen < 0) {
    direction = 'TENANT_OWES';
  } else {
    direction = 'SETTLED_ZERO';
  }

  const summaryLines = [
    `Move-Out Settlement — ${input.tenantName}`,
    `Deposit Held: ${formatRm(heldDepositSen)}`,
  ];

  if (unpaidBalanceSen > 0) {
    summaryLines.push(`Less Unpaid Bills: -${formatRm(unpaidBalanceSen)}`);
  } else if (unpaidBalanceSen < 0) {
    summaryLines.push(`Plus Overpayment Credit: +${formatRm(Math.abs(unpaidBalanceSen))}`);
  } else {
    summaryLines.push('Unpaid Bills: RM 0.00');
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
    summaryLines.push('Final Settlement: RM 0.00 (Settled)');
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

export function computeDepositRedistribution(depositAmountSen, recipientIds) {
  const recipients = uniqueIds(recipientIds);
  const totalSen = normalizeZero(Math.round(depositAmountSen));
  if (recipients.length === 0 || totalSen <= 0) {
    return {};
  }

  const base = Math.floor(totalSen / recipients.length);
  const rem = totalSen % recipients.length;
  const out = {};

  recipients.forEach((tenantId, index) => {
    out[tenantId] = normalizeZero(base + (index < rem ? 1 : 0));
  });

  return out;
}
