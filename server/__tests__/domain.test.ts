import { describe, expect, it } from 'vitest';
import * as sharedCalc from '../../shared/calculator';
import * as sharedMoney from '../../shared/money';
import * as sharedRounding from '../../shared/rounding';
import type { BillItem, LedgerTransaction, PaymentSubmission, Tenant } from '../../shared/types';
import * as serverDomain from '../domain.js';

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

function makeBill(
  overrides: Partial<BillItem> & { id: string; type: BillItem['type']; label: string },
): BillItem {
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

describe('server/domain.js parity with shared/rounding.ts & shared/money.ts', () => {
  it('matches roundShareSen identically across smart, exact, and round_up_10 modes', () => {
    const samples = [
      0,
      1,
      100,
      3330,
      3331,
      3333,
      3334,
      3335,
      3336,
      3337,
      3338,
      3339,
      10000 / 3,
      10100 / 3,
      6240 / 3,
      4950 / 3,
      -3333,
      -3335,
      -3336,
      -3338,
      -10000 / 3,
      -10100 / 3,
    ];
    const modes: Array<'smart' | 'exact' | 'round_up_10'> = ['smart', 'exact', 'round_up_10'];

    for (const mode of modes) {
      for (const raw of samples) {
        expect(serverDomain.roundShareSen(raw, mode)).toBe(
          sharedRounding.roundShareSen(raw, mode),
        );
      }
    }
  });

  it('matches money parsing and formatting helpers identically', () => {
    const inputs: Array<number | string> = [
      0,
      572.3,
      19.99,
      112.5,
      -6.6,
      'RM 1,400.00',
      '-RM 6.60',
      'MYR 572,30',
    ];
    for (const inp of inputs) {
      expect(serverDomain.rmToSen(inp)).toBe(sharedMoney.rmToSen(inp));
    }

    const senValues = [0, 150, 1650, 2080, 3333, 40000, 57230, 140000, -660, -6000];
    for (const sen of senValues) {
      expect(serverDomain.senToRm(sen)).toBe(sharedMoney.senToRm(sen));
      expect(serverDomain.formatRm(sen)).toBe(sharedMoney.formatRm(sen));
      expect(serverDomain.formatCompactRm(sen)).toBe(sharedMoney.formatCompactRm(sen));
      expect(serverDomain.formatSignedRm(sen)).toBe(sharedMoney.formatSignedRm(sen));
      expect(serverDomain.formatSignedRm(sen, { compact: true })).toBe(
        sharedMoney.formatSignedRm(sen, { compact: true }),
      );
    }
  });
});

describe('server/domain.js parity with shared/calculator.ts', () => {
  const atie = makeTenant({ id: 'atie', name: 'Atie', baseRentSen: 40000, sortOrder: 1 });
  const dannish = makeTenant({ id: 'dannish', name: 'Dannish', baseRentSen: 40000, sortOrder: 2 });
  const albar = makeTenant({
    id: 'albar',
    name: 'Albar',
    baseRentSen: 37500,
    depositBalanceSen: 0,
    sortOrder: 3,
  });
  const aryan = makeTenant({
    id: 'aryan',
    name: 'Aryan',
    baseRentSen: 0,
    isHouseLead: true,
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
      id: 'b-door',
      type: 'misc',
      splitMode: 'equal',
      label: 'main door+locker',
      totalAmountSen: 4950,
      participantIds: ['atie', 'dannish', 'aryan'],
      sortOrder: 2,
    }),
    makeBill({
      id: 'b-dan-credit',
      type: 'misc',
      splitMode: 'individual',
      label: 'credit',
      tenantId: 'dannish',
      totalAmountSen: -660,
      sortOrder: 3,
    }),
    makeBill({
      id: 'b-tv',
      type: 'misc',
      splitMode: 'reimbursement',
      label: 'TV delivery',
      totalAmountSen: 9000,
      participantIds: ['atie', 'dannish', 'albar'],
      paidByTenantId: 'atie',
      sortOrder: 4,
    }),
    makeBill({
      id: 'b-rent',
      type: 'rent',
      label: 'rent',
      manualOverrides: { atie: 40000, dannish: 40000, albar: 37500 },
      sortOrder: 5,
    }),
    makeBill({
      id: 'b-electric',
      type: 'variable_shared',
      label: 'electric',
      totalAmountSen: 6240,
      participantIds: ['atie', 'dannish', 'aryan'],
      sortOrder: 6,
    }),
    makeBill({
      id: 'b-wifi',
      type: 'fixed_shared',
      label: 'wifi',
      totalAmountSen: 10500,
      participantIds: ['atie', 'dannish', 'aryan'],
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
  ];

  const ledgerTransactions: LedgerTransaction[] = [
    {
      id: 'tx-1',
      cycleId: '2026-12',
      tenantId: 'atie',
      type: 'RECEIPT_CONFIRM',
      amountSen: 30000,
      createdBy: 'aryanaares2005@gmail.com',
      createdAt: NOW,
    },
    {
      id: 'tx-2',
      cycleId: '2026-12',
      tenantId: 'dannish',
      type: 'MANUAL_PAYMENT',
      amountSen: 55000,
      createdBy: 'aryanaares2005@gmail.com',
      createdAt: NOW,
    },
  ];

  const submissions: PaymentSubmission[] = [
    {
      id: 'sub-1',
      cycleId: '2026-12',
      tenantId: 'atie',
      tenantName: 'Atie',
      status: 'PENDING_REVIEW',
      receiptFileId: 'file-1',
      fileName: 'receipt.webp',
      mimeType: 'image/webp',
      fileSizeBytes: 50000,
      fileSha256: 'a'.repeat(64),
      declaredAmountSen: 21230,
      confirmedAmountSen: 0,
      submittedAt: NOW,
      updatedAt: NOW,
      ocrResult: {
        sourceKind: 'image_ocr',
        expectedDueSen: 21230,
        amountSen: 21230,
        amountConfidence: 'high',
        amountCandidates: [],
        amountMatchStatus: 'EXACT_MATCH',
        differenceSen: 0,
        remainingAfterPaymentSen: 0,
        transactionStatus: 'SUCCESS',
        statusKeywordsMatched: ['successful'],
        payeeNameExtracted: 'MUHAMMAD ARYAN AARES',
        payeeMatchStatus: 'MATCH',
        payeeMatchScore: 1,
        payeeMatchedVia: 'name',
        detectedBank: 'CIMB',
        bankMatched: true,
        referenceId: 'REF999999',
        normalizedReferenceId: 'REF999999',
        transactionDateIso: '2026-12-03',
        transactionDateRaw: '03 Dec 2026',
        rawTextSnippet: '',
        duplicateCheck: { isDuplicate: false, matchType: 'NONE' },
        isOldReceipt: false,
        warnings: [],
        needsManualReview: true,
        scannedAt: NOW,
      },
    },
  ];

  it('produces byte-identical equal splits, reimbursement splits, and bill shares', () => {
    expect(
      serverDomain.calculateEqualSplit(10000, ['atie', 'dannish', 'albar'], 'smart', {
        albar: 2500,
      }),
    ).toEqual(
      sharedCalc.calculateEqualSplit(10000, ['atie', 'dannish', 'albar'], 'smart', {
        albar: 2500,
      }),
    );

    expect(
      serverDomain.calculateReimbursementSplit(10100, ['atie', 'dannish', 'albar'], 'atie', 'smart'),
    ).toEqual(
      sharedCalc.calculateReimbursementSplit(10100, ['atie', 'dannish', 'albar'], 'atie', 'smart'),
    );

    expect(
      serverDomain.calculateReimbursementSplit(9000, ['atie', 'dannish', 'albar'], 'aryan', 'smart'),
    ).toEqual(
      sharedCalc.calculateReimbursementSplit(9000, ['atie', 'dannish', 'albar'], 'aryan', 'smart'),
    );

    for (const bill of billItems) {
      expect(serverDomain.computeBillShares(bill, 'smart')).toEqual(
        sharedCalc.computeBillShares(bill, 'smart'),
      );
    }
  });

  it('produces identical CycleOverview and RolloverCandidates', () => {
    const params = {
      cycleId: '2026-12',
      tenants: [atie, dannish, albar, aryan],
      billItems,
      ledgerTransactions,
      submissions,
      roundingMode: 'smart' as const,
    };

    const serverOverview = serverDomain.computeCycleOverview(params);
    const sharedOverview = sharedCalc.computeCycleOverview(params);
    expect(serverOverview).toEqual(sharedOverview);

    const serverCandidates = serverDomain.computeRolloverCandidates(
      serverOverview.statements,
      '2026-12',
    );
    const sharedCandidates = sharedCalc.computeRolloverCandidates(
      sharedOverview.statements,
      '2026-12',
    );
    expect(serverCandidates).toEqual(sharedCandidates);
  });

  it('produces identical MoveOutSettlementResult for refund, owes, zero, and credit cases', () => {
    const cases = [
      {
        tenantId: 'atie',
        tenantName: 'Atie',
        heldDepositSen: 140000,
        unpaidBalanceSen: 20000,
        deductions: [
          { label: 'Deep cleaning', amountSen: 8000 },
          { label: 'Lost key', amountSen: 1500 },
        ],
      },
      {
        tenantId: 'albar',
        tenantName: 'Albar',
        heldDepositSen: 105000,
        unpaidBalanceSen: 115000,
        deductions: [{ label: 'Door repair', amountSen: 5000 }],
      },
      {
        tenantId: 'dan',
        tenantName: 'Dannish',
        heldDepositSen: 140000,
        unpaidBalanceSen: 140000,
        deductions: [],
      },
      {
        tenantId: 'dan',
        tenantName: 'Dannish',
        heldDepositSen: 140000,
        unpaidBalanceSen: -660,
        deductions: [],
      },
    ];

    for (const input of cases) {
      expect(serverDomain.computeMoveOutSettlement(input)).toEqual(
        sharedCalc.computeMoveOutSettlement(input),
      );
    }
  });

  it('matches shared/calculator.ts identically on CARRYOVER_SETTLED arrears and credits', () => {
    const carryoverTxs: LedgerTransaction[] = [
      ...ledgerTransactions,
      {
        id: 'tx-co-atie',
        cycleId: '2026-12',
        tenantId: 'atie',
        type: 'CARRYOVER_SETTLED',
        amountSen: 21230,
        createdBy: 'House Admin',
        createdAt: NOW,
      },
      {
        id: 'tx-co-dan',
        cycleId: '2026-12',
        tenantId: 'dannish',
        type: 'CARRYOVER_SETTLED',
        amountSen: -5430,
        createdBy: 'House Admin',
        createdAt: NOW,
      },
    ];

    const params = {
      cycleId: '2026-12',
      tenants: [atie, dannish, albar, aryan],
      billItems,
      ledgerTransactions: carryoverTxs,
      submissions,
      roundingMode: 'smart' as const,
    };

    const serverOverview = serverDomain.computeCycleOverview(params);
    const sharedOverview = sharedCalc.computeCycleOverview(params);
    expect(serverOverview).toEqual(sharedOverview);

    const atieStmt = serverOverview.statements.find((s) => s.tenantId === 'atie')!;
    expect(atieStmt.status).toBe('CARRIED_FORWARD');
    expect(atieStmt.confirmedPaidSen).toBe(30000);
    expect(atieStmt.balanceSen).toBe(atieStmt.totalDueSen - 30000);

    const danStmt = serverOverview.statements.find((s) => s.tenantId === 'dannish')!;
    expect(danStmt.status).toBe('CARRIED_FORWARD');
    expect(danStmt.confirmedPaidSen).toBe(55000);

    expect(serverOverview.totalOverpaymentCreditsSen).toBe(0);
    expect(serverDomain.computeRolloverCandidates(serverOverview.statements, '2026-12')).toEqual(
      sharedCalc.computeRolloverCandidates(sharedOverview.statements, '2026-12'),
    );
  });

  it('matches shared/calculator.ts identically on computeDepositRedistribution', () => {
    expect(serverDomain.computeDepositRedistribution(105000, ['danish', 'atie', 'aryan'])).toEqual(
      sharedCalc.computeDepositRedistribution(105000, ['danish', 'atie', 'aryan']),
    );
    expect(serverDomain.computeDepositRedistribution(100000, ['a', 'b', 'c', 'b'])).toEqual(
      sharedCalc.computeDepositRedistribution(100000, ['a', 'b', 'c', 'b']),
    );
    expect(serverDomain.computeDepositRedistribution(105000, [])).toEqual(
      sharedCalc.computeDepositRedistribution(105000, []),
    );
    expect(serverDomain.computeDepositRedistribution(0, ['danish'])).toEqual(
      sharedCalc.computeDepositRedistribution(0, ['danish']),
    );
  });
});

describe('server/storage.js binary validation helpers', () => {
  it('validates base64 decoding, magic bytes, SHA-256 hashing, and 700 KiB cap', async () => {
    const storage = await import('../storage.js');

    // Valid PDF header
    const pdfBytes = Buffer.from('%PDF-1.4\n%test receipt\n', 'ascii');
    const decodedPdf = storage.decodeBase64ToBuffer(
      `data:application/pdf;base64,${pdfBytes.toString('base64')}`,
    );
    expect(decodedPdf.equals(pdfBytes)).toBe(true);
    expect(() => storage.validateMagicBytes(decodedPdf, 'application/pdf')).not.toThrow();
    expect(storage.computeSha256Hex(decodedPdf)).toMatch(/^[a-f0-9]{64}$/);

    // Valid PNG header
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    expect(() => storage.validateMagicBytes(pngBytes, 'image/png')).not.toThrow();
    expect(() => storage.validateMagicBytes(pngBytes, 'application/pdf')).toThrow(
      storage.StorageValidationError,
    );

    // Valid WebP header
    const webpBytes = Buffer.from('RIFF\x12\x00\x00\x00WEBPVP8 ', 'latin1');
    expect(() => storage.validateMagicBytes(webpBytes, 'image/webp')).not.toThrow();

    // Oversized > 700 KiB rejected cleanly
    const oversized = Buffer.alloc(storage.MAX_FILE_BYTES + 1, 0x41);
    expect(() => storage.decodeBase64ToBuffer(oversized.toString('base64'))).toThrow(
      storage.StorageValidationError,
    );

    // Filename sanitization strips traversal & control characters
    expect(storage.sanitizeFileName('../../evil\r\n"receipt".pdf')).toBe('.._.._evil_receipt_.pdf');
  });
});

