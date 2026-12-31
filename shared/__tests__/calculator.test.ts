import { describe, expect, it } from 'vitest';
import {
  calculateEqualSplit,
  calculateReimbursementSplit,
  computeBillShares,
  computeCycleOverview,
  computeDepositRedistribution,
  computeMoveOutSettlement,
  computeRolloverCandidates,
  computeTenantStatement,
} from '../calculator';
import { formatCompactRm, formatRm, formatSignedRm, rmToSen, senToRm } from '../money';
import { roundShareSen } from '../rounding';
import type { BillItem, LedgerTransaction, PaymentSubmission, Tenant } from '../types';

const NOW = '2026-12-01T00:00:00.000Z';

function makeTenant(overrides: Partial<Tenant> & { id: string; name: string }): Tenant {
  return {
    baseRentSen: 40000,
    isHouseLead: false,
    includeInDefaultSplits: true,
    status: 'active',
    depositBalanceSen: 140000,
    sortOrder: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeBill(overrides: Partial<BillItem> & { id: string; type: BillItem['type']; label: string }): BillItem {
  return {
    cycleId: '2026-12',
    totalAmountSen: 0,
    participantIds: [],
    sortOrder: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makePendingSubmission(
  overrides: Partial<PaymentSubmission> & { id: string; tenantId: string; amountSen: number },
): PaymentSubmission {
  const { amountSen, ...rest } = overrides;
  return {
    cycleId: '2026-12',
    tenantName: 'Atie',
    status: 'PENDING_REVIEW',
    receiptFileId: `file-${overrides.id}`,
    fileName: 'receipt.webp',
    mimeType: 'image/webp',
    fileSizeBytes: 120_000,
    fileSha256: `hash-${overrides.id}`,
    declaredAmountSen: amountSen,
    confirmedAmountSen: 0,
    submittedAt: NOW,
    updatedAt: NOW,
    ocrResult: {
      sourceKind: 'image_ocr',
      expectedDueSen: 57230,
      amountSen,
      amountConfidence: 'high',
      amountCandidates: [],
      amountMatchStatus: amountSen === 57230 ? 'EXACT_MATCH' : 'PARTIAL',
      differenceSen: amountSen - 57230,
      remainingAfterPaymentSen: 57230 - amountSen,
      transactionStatus: 'SUCCESS',
      statusKeywordsMatched: ['successful'],
      payeeNameExtracted: 'MUHAMMAD ARYAN AARES',
      payeeMatchStatus: 'MATCH',
      payeeMatchScore: 1,
      payeeMatchedVia: 'name',
      detectedBank: 'CIMB',
      bankMatched: true,
      referenceId: 'REF123456',
      normalizedReferenceId: 'REF123456',
      transactionDateIso: '2026-12-03',
      transactionDateRaw: '03 Dec 2026',
      rawTextSnippet: '',
      duplicateCheck: { isDuplicate: false, matchType: 'NONE' },
      isOldReceipt: false,
      warnings: [],
      needsManualReview: true,
      scannedAt: NOW,
    },
    ...rest,
  };
}

describe('money helpers (integer sen)', () => {
  it('converts MYR numbers and formatted strings to integer sen without float drift', () => {
    expect(rmToSen(572.3)).toBe(57230);
    expect(rmToSen(19.99)).toBe(1999);
    expect(rmToSen(112.5)).toBe(11250);
    expect(rmToSen(-6.6)).toBe(-660);
    expect(rmToSen('RM 1,400.00')).toBe(140000);
    expect(rmToSen('-RM 6.60')).toBe(-660);
    expect(rmToSen('MYR 572,30')).toBe(57230);
    expect(rmToSen(0)).toBe(0);
    expect(rmToSen(-0)).toBe(0);
    expect(senToRm(57230)).toBe(572.3);
    expect(senToRm(-660)).toBe(-6.6);
  });

  it('formats standard, compact, and signed MYR strings accurately', () => {
    expect(formatRm(57230)).toBe('RM 572.30');
    expect(formatRm(140000)).toBe('RM 1,400.00');
    expect(formatRm(-660)).toBe('-RM 6.60');
    expect(formatRm(0)).toBe('RM 0.00');

    expect(formatCompactRm(40000)).toBe('RM 400');
    expect(formatCompactRm(1650)).toBe('RM 16.5');
    expect(formatCompactRm(3333)).toBe('RM 33.33');
    expect(formatCompactRm(1650, { showCurrency: false })).toBe('16.5');

    expect(formatSignedRm(1650)).toBe('+RM 16.50');
    expect(formatSignedRm(-660)).toBe('-RM 6.60');
    expect(formatSignedRm(0)).toBe('RM 0.00');
    expect(formatSignedRm(1650, { compact: true })).toBe('+RM 16.5');
  });
});

describe('roundShareSen (Smart Rounding, Exact, Round-Up-10)', () => {
  it('implements user Smart Rounding rule: keep .x0-.x5 as-is, round .x6-.x9 up to next 10 sen', () => {
    // Keep as-is (rem <= 5)
    expect(roundShareSen(3330, 'smart')).toBe(3330); // .30 -> .30
    expect(roundShareSen(10000 / 3, 'smart')).toBe(3333); // 33.333... -> .33
    expect(roundShareSen(3334, 'smart')).toBe(3334); // .34 -> .34
    expect(roundShareSen(3335, 'smart')).toBe(3335); // .35 -> .35

    // Round away from zero to next 10 sen (rem >= 6)
    expect(roundShareSen(3336, 'smart')).toBe(3340); // .36 -> .40
    expect(roundShareSen(10100 / 3, 'smart')).toBe(3370); // 33.666... -> 33.67 -> .70
    expect(roundShareSen(3338, 'smart')).toBe(3340); // .38 -> .40
    expect(roundShareSen(3339, 'smart')).toBe(3340); // .39 -> .40

    // Exact clean splits remain untouched
    expect(roundShareSen(6240 / 3, 'smart')).toBe(2080); // RM 20.80
    expect(roundShareSen(4950 / 3, 'smart')).toBe(1650); // RM 16.50

    // Symmetric negative rounding away from zero
    expect(roundShareSen(-3333, 'smart')).toBe(-3333);
    expect(roundShareSen(-3338, 'smart')).toBe(-3340);
    expect(roundShareSen(0, 'smart')).toBe(0);
  });

  it('supports exact and round_up_10 rounding modes', () => {
    expect(roundShareSen(10000 / 3, 'exact')).toBe(3333);
    expect(roundShareSen(10100 / 3, 'exact')).toBe(3367);
    expect(roundShareSen(3338, 'exact')).toBe(3338);

    expect(roundShareSen(10000 / 3, 'round_up_10')).toBe(3340);
    expect(roundShareSen(3331, 'round_up_10')).toBe(3340);
    expect(roundShareSen(3330, 'round_up_10')).toBe(3330);
    expect(roundShareSen(6240 / 3, 'round_up_10')).toBe(2080);
  });
});

describe('WhatsApp housemate scenario & House Lead self-settled KPIs', () => {
  const atie = makeTenant({ id: 'atie', name: 'Atie', baseRentSen: 40000, depositBalanceSen: 140000, sortOrder: 1 });
  const dannish = makeTenant({ id: 'dannish', name: 'Dannish', baseRentSen: 40000, depositBalanceSen: 140000, sortOrder: 2 });
  const albar = makeTenant({ id: 'albar', name: 'Albar', baseRentSen: 37500, depositBalanceSen: 0, sortOrder: 3 });
  const aryan = makeTenant({
    id: 'aryan',
    name: 'Aryan',
    baseRentSen: 0,
    isHouseLead: true,
    depositBalanceSen: 140000,
    sortOrder: 4,
  });

  const billItems: BillItem[] = [
    makeBill({
      id: 'b-atie-prev',
      type: 'misc',
      splitMode: 'individual',
      label: 'previous balance',
      tenantId: 'atie',
      totalAmountSen: 10000,
      isCarryOver: true,
      sortOrder: 1,
    }),
    makeBill({
      id: 'b-dan-prev',
      type: 'misc',
      splitMode: 'individual',
      label: 'previous balance',
      tenantId: 'dannish',
      totalAmountSen: 10000,
      isCarryOver: true,
      sortOrder: 1,
    }),
    makeBill({
      id: 'b-door-locker',
      type: 'misc',
      splitMode: 'equal',
      label: 'main door+locker',
      totalAmountSen: 4950, // RM 49.50 / 3 = RM 16.50
      participantIds: ['atie', 'dannish', 'aryan'],
      sortOrder: 2,
    }),
    makeBill({
      id: 'b-dan-credit',
      type: 'misc',
      splitMode: 'individual',
      label: 'credit',
      tenantId: 'dannish',
      totalAmountSen: -660, // -RM 6.60
      sortOrder: 3,
    }),
    makeBill({
      id: 'b-rent',
      type: 'rent',
      label: 'rent',
      manualOverrides: { atie: 40000, dannish: 40000, albar: 37500 },
      sortOrder: 4,
    }),
    makeBill({
      id: 'b-electric',
      type: 'variable_shared',
      label: 'electric',
      totalAmountSen: 6240, // RM 62.40 / 3 = RM 20.80
      participantIds: ['atie', 'dannish', 'aryan'],
      billProofFileId: 'tnb-dec-2026',
      billProofName: 'TNB_Dec2026.pdf',
      billProofMimeType: 'application/pdf',
      sortOrder: 5,
    }),
    makeBill({
      id: 'b-wifi',
      type: 'fixed_shared',
      label: 'wifi',
      totalAmountSen: 10500, // RM 105 / 3 = RM 35.00 (includes Aryan in denominator!)
      participantIds: ['atie', 'dannish', 'aryan'],
      sortOrder: 6,
    }),
    // Albar move-in package: 112.5 TA FEE + 1050 Deposit + 1.5 locker key
    makeBill({
      id: 'b-albar-ta',
      type: 'misc',
      splitMode: 'individual',
      label: 'TA FEE',
      tenantId: 'albar',
      totalAmountSen: 11250,
      sortOrder: 7,
    }),
    makeBill({
      id: 'b-albar-depo',
      type: 'misc',
      splitMode: 'individual',
      label: 'Deposit',
      tenantId: 'albar',
      totalAmountSen: 105000,
      creditsDeposit: true,
      sortOrder: 8,
    }),
    makeBill({
      id: 'b-albar-key',
      type: 'misc',
      splitMode: 'individual',
      label: 'locker key',
      tenantId: 'albar',
      totalAmountSen: 150,
      sortOrder: 9,
    }),
  ];

  it('reproduces Aryan WhatsApp numbers to the exact sen and marks House Lead SELF_SETTLED', () => {
    const overview = computeCycleOverview({
      cycleId: '2026-12',
      tenants: [atie, dannish, albar, aryan],
      billItems,
      roundingMode: 'smart',
    });

    const atieStmt = overview.statements.find((s) => s.tenantId === 'atie')!;
    const dannishStmt = overview.statements.find((s) => s.tenantId === 'dannish')!;
    const albarStmt = overview.statements.find((s) => s.tenantId === 'albar')!;
    const aryanStmt = overview.statements.find((s) => s.tenantId === 'aryan')!;

    // Atie: 100 + 16.50 + 400 + 20.80 + 35 = RM 572.30
    expect(atieStmt.totalDueSen).toBe(57230);
    expect(atieStmt.balanceSen).toBe(57230);
    expect(atieStmt.status).toBe('UNPAID');
    expect(atieStmt.formulaString).toBe(
      '100 (previous balance) + 16.5 (main door+locker) + 400 (rent) + 20.8 (electric) + 35 (wifi)',
    );
    expect(atieStmt.lines.find((l) => l.label === 'electric')?.billProofFileId).toBe('tnb-dec-2026');

    // Dannish: 100 + 16.50 - 6.60 + 400 + 20.80 + 35 = RM 565.70
    expect(dannishStmt.totalDueSen).toBe(56570);
    expect(dannishStmt.chargesTotalSen).toBe(57230);
    expect(dannishStmt.creditsTotalSen).toBe(-660);
    expect(dannishStmt.formulaString).toContain('- 6.6 (credit)');

    // Albar: 375 + 112.50 + 1050 + 1.50 = RM 1,539.00
    expect(albarStmt.totalDueSen).toBe(153900);
    expect(albarStmt.lines.find((l) => l.label === 'Deposit')?.creditsDeposit).toBe(true);

    // Aryan: included in 3-way splits (16.50 + 20.80 + 35 = 72.30) but SELF_SETTLED!
    expect(aryanStmt.totalDueSen).toBe(7230);
    expect(aryanStmt.status).toBe('SELF_SETTLED');

    // House Lead is EXCLUDED from collectible & outstanding KPIs!
    expect(overview.totalBillableTenantCount).toBe(3);
    expect(overview.collectibleExpectedSen).toBe(57230 + 56570 + 153900);
    expect(overview.totalOutstandingSen).toBe(57230 + 56570 + 153900);
  });
});

describe('TV delivery upfront reimbursement & manual overrides', () => {
  it('credits payer (share - total) when payer is in participants', () => {
    // Atie paid RM 90.00 delivery upfront for Atie, Dannish, and Albar (RM 30 each).
    const shares = calculateReimbursementSplit(9000, ['atie', 'dannish', 'albar'], 'atie', 'smart');
    expect(shares).toEqual({
      atie: -6000, // 3000 - 9000 = -RM 60.00 net credit
      dannish: 3000, // +RM 30.00
      albar: 3000, // +RM 30.00
    });
  });

  it('credits payer (-total) when payer is NOT in participants', () => {
    // Aryan paid RM 90.00 upfront exclusively for Atie, Dannish, and Albar.
    const shares = calculateReimbursementSplit(9000, ['atie', 'dannish', 'albar'], 'aryan', 'smart');
    expect(shares).toEqual({
      atie: 3000,
      dannish: 3000,
      albar: 3000,
      aryan: -9000,
    });
  });

  it('applies Smart Rounding on uneven upfront reimbursement and honors manual overrides', () => {
    // RM 100 / 3 = RM 33.33 (smart keeps .33); payer net = 3333 - 10000 = -6667
    const uneven = calculateReimbursementSplit(10000, ['atie', 'dannish', 'albar'], 'atie', 'smart');
    expect(uneven).toEqual({
      atie: -6667,
      dannish: 3333,
      albar: 3333,
    });

    // Manual override on equal split
    const overridden = calculateEqualSplit(10500, ['atie', 'dannish', 'albar'], 'smart', {
      albar: 2500,
    });
    expect(overridden).toEqual({
      atie: 3500,
      dannish: 3500,
      albar: 2500,
    });
  });

  it('integrates reimbursement bill into tenant statement with clear split detail', () => {
    const atie = makeTenant({ id: 'atie', name: 'Atie', baseRentSen: 40000 });
    const dannish = makeTenant({ id: 'dannish', name: 'Dannish', baseRentSen: 40000 });
    const bills: BillItem[] = [
      makeBill({ id: 'rent-atie', type: 'rent', label: 'Rent', tenantId: 'atie', totalAmountSen: 40000, sortOrder: 1 }),
      makeBill({ id: 'rent-dan', type: 'rent', label: 'Rent', tenantId: 'dannish', totalAmountSen: 40000, sortOrder: 1 }),
      makeBill({
        id: 'tv-delivery',
        type: 'misc',
        splitMode: 'reimbursement',
        label: 'TV delivery',
        totalAmountSen: 9000,
        participantIds: ['atie', 'dannish', 'albar'],
        paidByTenantId: 'atie',
        sortOrder: 2,
      }),
    ];

    expect(computeBillShares(bills[2])).toEqual({ atie: -6000, dannish: 3000, albar: 3000 });

    const atieStmt = computeTenantStatement({
      cycleId: '2026-12',
      tenant: atie,
      billItems: bills,
      tenantNamesById: { atie: 'Atie', dannish: 'Dannish', albar: 'Albar' },
    });
    const danStmt = computeTenantStatement({
      cycleId: '2026-12',
      tenant: dannish,
      billItems: bills,
      tenantNamesById: { atie: 'Atie', dannish: 'Dannish', albar: 'Albar' },
    });

    // Atie owes 400 - 60 = RM 340.00
    expect(atieStmt.totalDueSen).toBe(34000);
    expect(atieStmt.lines[1].kind).toBe('reimbursement_credit');
    expect(atieStmt.lines[1].splitDetail).toContain('Paid RM 90.00 upfront');

    // Dannish owes 400 + 30 = RM 430.00
    expect(danStmt.totalDueSen).toBe(43000);
    expect(danStmt.lines[1].kind).toBe('reimbursement_share');
    expect(danStmt.lines[1].splitDetail).toContain('paid by Atie');
  });
});

describe('Partial, full, overpayment, pending review & reversal ledger state machine', () => {
  const atie = makeTenant({ id: 'atie', name: 'Atie' });
  const bills: BillItem[] = [
    makeBill({ id: 'b1', type: 'rent', label: 'Rent', tenantId: 'atie', totalAmountSen: 57230 }),
  ];

  it('keeps balance untouched when a receipt is PENDING_REVIEW (OCR never confirms)', () => {
    const pendingSub = makePendingSubmission({ id: 'sub-1', tenantId: 'atie', amountSen: 57230 });
    const stmt = computeTenantStatement({
      cycleId: '2026-12',
      tenant: atie,
      billItems: bills,
      submissions: [pendingSub],
      ledgerTransactions: [],
    });

    expect(stmt.confirmedPaidSen).toBe(0);
    expect(stmt.balanceSen).toBe(57230);
    expect(stmt.pendingSubmissionCount).toBe(1);
    expect(stmt.pendingReviewSen).toBe(57230);
    expect(stmt.status).toBe('PENDING_REVIEW');
  });

  it('tracks multiple partial confirmations until settled, overpayments, and admin reversals', () => {
    const tx1: LedgerTransaction = {
      id: 'tx-1',
      cycleId: '2026-12',
      tenantId: 'atie',
      type: 'RECEIPT_CONFIRM',
      amountSen: 30000,
      submissionId: 'sub-1',
      createdBy: 'admin',
      createdAt: NOW,
    };

    const partialStmt = computeTenantStatement({
      cycleId: '2026-12',
      tenant: atie,
      billItems: bills,
      ledgerTransactions: [tx1],
    });
    expect(partialStmt.confirmedPaidSen).toBe(30000);
    expect(partialStmt.balanceSen).toBe(27230);
    expect(partialStmt.status).toBe('PARTIAL');

    const tx2: LedgerTransaction = {
      id: 'tx-2',
      cycleId: '2026-12',
      tenantId: 'atie',
      type: 'RECEIPT_CONFIRM',
      amountSen: 27230,
      submissionId: 'sub-2',
      createdBy: 'admin',
      createdAt: NOW,
    };

    const paidStmt = computeTenantStatement({
      cycleId: '2026-12',
      tenant: atie,
      billItems: bills,
      ledgerTransactions: [tx1, tx2],
    });
    expect(paidStmt.balanceSen).toBe(0);
    expect(paidStmt.status).toBe('PAID');

    // Reversal of tx2 restores leftover RM 272.30 cleanly
    const txRev: LedgerTransaction = {
      id: 'tx-3',
      cycleId: '2026-12',
      tenantId: 'atie',
      type: 'REVERSAL',
      amountSen: -27230,
      relatedTransactionId: 'tx-2',
      createdBy: 'admin',
      createdAt: NOW,
    };
    const reversedStmt = computeTenantStatement({
      cycleId: '2026-12',
      tenant: atie,
      billItems: bills,
      ledgerTransactions: [tx1, tx2, txRev],
    });
    expect(reversedStmt.balanceSen).toBe(27230);
    expect(reversedStmt.status).toBe('PARTIAL');

    // Overpayment creates negative balance credit
    const overpayTx: LedgerTransaction = {
      id: 'tx-over',
      cycleId: '2026-12',
      tenantId: 'atie',
      type: 'MANUAL_PAYMENT',
      amountSen: 60000,
      createdBy: 'admin',
      createdAt: NOW,
    };
    const overpaidStmt = computeTenantStatement({
      cycleId: '2026-12',
      tenant: atie,
      billItems: bills,
      ledgerTransactions: [overpayTx],
    });
    expect(overpaidStmt.balanceSen).toBe(-2770);
    expect(overpaidStmt.status).toBe('OVERPAID');
  });
});

describe('Month rollover candidates & move-out deposit settlement', () => {
  it('identifies unpaid arrears and overpayment credits while excluding PAID, CARRIED_FORWARD, and House Lead', () => {
    const tenants = [
      makeTenant({ id: 'atie', name: 'Atie', sortOrder: 1 }),
      makeTenant({ id: 'dannish', name: 'Dannish', sortOrder: 2 }),
      makeTenant({ id: 'albar', name: 'Albar', sortOrder: 3 }),
      makeTenant({ id: 'aryan', name: 'Aryan', isHouseLead: true, sortOrder: 4 }),
      makeTenant({ id: 'already', name: 'AlreadyRolled', sortOrder: 5 }),
    ];

    const bills: BillItem[] = [
      makeBill({ id: 'b1', cycleId: '2026-11', type: 'rent', label: 'Rent', tenantId: 'atie', totalAmountSen: 40000 }),
      makeBill({ id: 'b2', cycleId: '2026-11', type: 'rent', label: 'Rent', tenantId: 'dannish', totalAmountSen: 40000 }),
      makeBill({ id: 'b3', cycleId: '2026-11', type: 'rent', label: 'Rent', tenantId: 'albar', totalAmountSen: 37500 }),
      makeBill({ id: 'b4', cycleId: '2026-11', type: 'fixed_shared', label: 'WiFi', totalAmountSen: 10500, participantIds: ['atie', 'dannish', 'aryan'] }),
      makeBill({ id: 'b5', cycleId: '2026-11', type: 'rent', label: 'Rent', tenantId: 'already', totalAmountSen: 30000 }),
    ];

    const txs: LedgerTransaction[] = [
      // Atie paid RM 335 out of RM 435 -> +RM 100 arrears
      { id: 't1', cycleId: '2026-11', tenantId: 'atie', type: 'RECEIPT_CONFIRM', amountSen: 33500, createdBy: 'admin', createdAt: NOW },
      // Dannish paid RM 441.60 out of RM 435 -> -RM 6.60 credit
      { id: 't2', cycleId: '2026-11', tenantId: 'dannish', type: 'RECEIPT_CONFIRM', amountSen: 44160, createdBy: 'admin', createdAt: NOW },
      // Albar paid exact RM 375 -> RM 0
      { id: 't3', cycleId: '2026-11', tenantId: 'albar', type: 'RECEIPT_CONFIRM', amountSen: 37500, createdBy: 'admin', createdAt: NOW },
    ];

    const overview = computeCycleOverview({
      cycleId: '2026-11',
      tenants,
      billItems: bills,
      ledgerTransactions: txs,
      carriedForwardTenantIds: ['already'],
    });

    const candidates = computeRolloverCandidates(overview.statements, '2026-11');
    expect(candidates).toHaveLength(2);

    expect(candidates[0]).toMatchObject({
      tenantId: 'atie',
      balanceSen: 10000,
      kind: 'ARREARS',
      selectedByDefault: true,
    });
    expect(candidates[1]).toMatchObject({
      tenantId: 'dannish',
      balanceSen: -660,
      kind: 'CREDIT',
      selectedByDefault: true,
    });
  });

  it('computes move-out settlement for refund, tenant-owes, exact zero, and credit cases', () => {
    const refund = computeMoveOutSettlement({
      tenantId: 'atie',
      tenantName: 'Atie',
      heldDepositSen: 140000,
      unpaidBalanceSen: 20000,
      deductions: [
        { label: 'Deep cleaning', amountSen: 8000 },
        { label: 'Lost locker key', amountSen: 1500 },
      ],
    });
    expect(refund.deductionsTotalSen).toBe(9500);
    expect(refund.netRefundSen).toBe(110500); // RM 1,105.00
    expect(refund.direction).toBe('REFUND_TO_TENANT');
    expect(refund.summaryText).toContain('RM 1,105.00');

    const owes = computeMoveOutSettlement({
      tenantId: 'albar',
      tenantName: 'Albar',
      heldDepositSen: 105000,
      unpaidBalanceSen: 115000,
      deductions: [{ label: 'Door repair', amountSen: 5000 }],
    });
    expect(owes.netRefundSen).toBe(-15000);
    expect(owes.direction).toBe('TENANT_OWES');
    expect(owes.summaryText).toContain('RM 150.00');

    const zero = computeMoveOutSettlement({
      tenantId: 'dan',
      tenantName: 'Dannish',
      heldDepositSen: 140000,
      unpaidBalanceSen: 140000,
      deductions: [],
    });
    expect(zero.netRefundSen).toBe(0);
    expect(zero.direction).toBe('SETTLED_ZERO');

    // Overpayment credit increases refund beyond held deposit
    const withCredit = computeMoveOutSettlement({
      tenantId: 'dan',
      tenantName: 'Dannish',
      heldDepositSen: 140000,
      unpaidBalanceSen: -660,
      deductions: [],
    });
    expect(withCredit.netRefundSen).toBe(140660);
    expect(withCredit.direction).toBe('REFUND_TO_TENANT');
  });

  it('excludes CARRYOVER_SETTLED from confirmedPaidSen, collectiblePaidSen, outstanding, and overpayment KPIs', () => {
    const tenants = [
      makeTenant({ id: 'atie', name: 'Atie', sortOrder: 1 }),
      makeTenant({ id: 'dannish', name: 'Dannish', sortOrder: 2 }),
    ];
    const bills: BillItem[] = [
      makeBill({ id: 'b1', cycleId: '2026-12', type: 'rent', label: 'Rent', tenantId: 'atie', totalAmountSen: 50000 }),
      makeBill({ id: 'b2', cycleId: '2026-12', type: 'rent', label: 'Rent', tenantId: 'dannish', totalAmountSen: 40000 }),
    ];
    const txs: LedgerTransaction[] = [
      // Atie paid RM 300 in Dec; RM 200 unpaid rolled over to Jan
      { id: 't1', cycleId: '2026-12', tenantId: 'atie', type: 'RECEIPT_CONFIRM', amountSen: 30000, createdBy: 'House Admin', createdAt: NOW },
      { id: 't2', cycleId: '2026-12', tenantId: 'atie', type: 'CARRYOVER_SETTLED', amountSen: 20000, createdBy: 'House Admin', createdAt: NOW },
      // Dannish overpaid RM 406.60 in Dec; -RM 6.60 credit rolled over to Jan
      { id: 't3', cycleId: '2026-12', tenantId: 'dannish', type: 'RECEIPT_CONFIRM', amountSen: 40660, createdBy: 'House Admin', createdAt: NOW },
      { id: 't4', cycleId: '2026-12', tenantId: 'dannish', type: 'CARRYOVER_SETTLED', amountSen: -660, createdBy: 'House Admin', createdAt: NOW },
    ];

    const overview = computeCycleOverview({
      cycleId: '2026-12',
      tenants,
      billItems: bills,
      ledgerTransactions: txs,
    });

    const atieStmt = overview.statements.find((s) => s.tenantId === 'atie')!;
    const danStmt = overview.statements.find((s) => s.tenantId === 'dannish')!;

    expect(atieStmt.status).toBe('CARRIED_FORWARD');
    expect(atieStmt.isCarriedForward).toBe(true);
    expect(atieStmt.confirmedPaidSen).toBe(30000);
    expect(atieStmt.balanceSen).toBe(20000);

    expect(danStmt.status).toBe('CARRIED_FORWARD');
    expect(danStmt.isCarriedForward).toBe(true);
    expect(danStmt.confirmedPaidSen).toBe(40660);
    expect(danStmt.balanceSen).toBe(-660);

    expect(overview.collectiblePaidSen).toBe(30000 + 40660);
    expect(overview.totalOutstandingSen).toBe(0);
    expect(overview.totalOverpaymentCreditsSen).toBe(0);
    expect(computeRolloverCandidates(overview.statements, '2026-12')).toEqual([]);
  });

  it('redistributes a new tenant deposit evenly across existing holders with exact integer division', () => {
    // 3 existing holders at RM 1,400 each; new person pays RM 1,050 -> RM 350 each -> everyone holds RM 1,050
    const shares = computeDepositRedistribution(105000, ['danish', 'atie', 'aryan']);
    expect(shares).toEqual({ danish: 35000, atie: 35000, aryan: 35000 });
    expect(140000 - shares.danish).toBe(105000);
    expect(140000 - shares.atie).toBe(105000);
    expect(140000 - shares.aryan).toBe(105000);
    expect(105000 * 4).toBe(420000);

    // Non-divisible amount sums exactly to input total
    const oddShares = computeDepositRedistribution(100000, ['a', 'b', 'c', 'b']);
    expect(oddShares).toEqual({ a: 33334, b: 33333, c: 33333 });
    expect(Object.values(oddShares).reduce((s, n) => s + n, 0)).toBe(100000);

    // Empty recipients or non-positive amount returns empty map
    expect(computeDepositRedistribution(105000, [])).toEqual({});
    expect(computeDepositRedistribution(0, ['danish'])).toEqual({});
    expect(computeDepositRedistribution(-5000, ['danish'])).toEqual({});
  });
});

