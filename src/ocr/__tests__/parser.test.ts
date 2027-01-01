import { describe, expect, it } from 'vitest';
import { reconstructPdfLines } from '../clientOcr';
import {
  base64ToUint8Array,
  MAX_PDF_BYTES,
  ReceiptFileError,
  uint8ArrayToBase64,
  validatePdfForStorage,
} from '../compress';
import {
  buildOcrSummary,
  comparePayeeNames,
  detectDuplicateSubmission,
  mergeParsedReceipts,
  normalizeMalayName,
  parseReceiptText,
  type DuplicateCheckRecord,
  type ReceiptParseConfig,
} from '../parser';
import { applyOcrImageTransform, computeCentralLuminance } from '../preprocess';

const DEFAULT_CONFIG: ReceiptParseConfig = {
  expectedPayeeName: 'Muhammad Aryan Aares',
  payeeAliases: ['Aryan Aares'],
  expectedBankName: 'CIMB',
  bankAccountLast4: '4821',
  billingCycleId: '2026-12',
};

describe('Malaysian bank OCR parser — CIMB OCTO, Maybank MAE, TNG eWallet', () => {
  it('parses a clean CIMB OCTO receipt with exact match and zero warnings', () => {
    const cimbText = `
      CIMB OCTO
      Transfer Successful
      RM 572.30
      DuitNow Transfer
      Recipient Name | MUHAMMAD ARYAN AARES
      Recipient Bank | CIMB Bank
      Transfer Amount | RM 572.30
      Service Charge | RM 0.00
      Date & Time | 03 Dec 2026, 09:14 AM
      Reference No. | 20261203CIBBMYKL010ORM48291042
    `;

    const summary = buildOcrSummary({
      rawText: cimbText,
      sourceKind: 'pdf_text',
      config: DEFAULT_CONFIG,
      expectedDueSen: 57230,
      fileSha256: 'abc123',
      scannedAt: '2026-12-03T09:15:00.000Z',
    });

    expect(summary.amountSen).toBe(57230);
    expect(summary.amountConfidence).toBe('high');
    expect(summary.amountMatchStatus).toBe('EXACT_MATCH');
    expect(summary.differenceSen).toBe(0);
    expect(summary.remainingAfterPaymentSen).toBe(0);
    expect(summary.transactionStatus).toBe('SUCCESS');
    expect(summary.payeeMatchStatus).toBe('MATCH');
    expect(summary.detectedBank).toBe('CIMB');
    expect(summary.bankMatched).toBe(true);
    expect(summary.referenceId).toBe('20261203CIBBMYKL010ORM48291042');
    expect(summary.transactionDateIso).toBe('2026-12-03');
    expect(summary.isOldReceipt).toBe(false);
    expect(summary.warnings).toEqual([]);
    expect(summary.needsManualReview).toBe(true);
  });

  it('ignores Available Balance and Service Charge RM 0.00 distractors on Maybank MAE / M2U', () => {
    const maeText = `
      Maybank2u MAE
      Successful
      Available Balance: RM 1,829.31
      Service Charge: RM 0.00
      Bank Charges: MYR 0.00
      Transfer Amount: RM 572.30
      Transfer To: MUHAMMAD ARYAN AARES
      Receiving Bank: CIMB Bank
      Reference ID: 557096956M
      Date: 02/12/2026
    `;

    const summary = buildOcrSummary({
      rawText: maeText,
      sourceKind: 'image_ocr',
      config: DEFAULT_CONFIG,
      expectedDueSen: 57230,
    });

    expect(summary.amountSen).toBe(57230);
    expect(summary.amountConfidence).toBe('high');
    expect(summary.amountMatchStatus).toBe('EXACT_MATCH');
    expect(summary.detectedBank).toBe('CIMB');
    expect(summary.bankMatched).toBe(true);
    expect(summary.referenceId).toBe('557096956M');
    expect(summary.transactionDateIso).toBe('2026-12-02');
    expect(summary.warnings).toEqual([]);
  });

  it('never picks an excluded Available Balance even when it equals expectedDueSen', () => {
    // Tenant actually paid RM 300 partial while Available Balance happens to be RM 572.30
    const maePartialText = `
      Maybank2u
      Successful
      Amount | RM 300.00 | Available Balance | RM 572.30
      Service Charge | RM 0.00
      Recipient Name | MUHAMMAD ARYAN AARES
      Recipient Bank | CIMB Bank
    `;

    const summary = buildOcrSummary({
      rawText: maePartialText,
      sourceKind: 'pdf_text',
      config: DEFAULT_CONFIG,
      expectedDueSen: 57230,
    });

    expect(summary.amountSen).toBe(30000);
    expect(summary.amountMatchStatus).toBe('PARTIAL');
    expect(summary.differenceSen).toBe(-27230);
    expect(summary.remainingAfterPaymentSen).toBe(27230);
  });

  it('extracts debit "-RM" amounts from Touch n Go eWallet and flags partial payment leftover', () => {
    const tngText = `
      Touch 'n Go eWallet
      Successful
      -RM 300.00
      Paid to
      Muhammad Aryan Aares
      DuitNow Transfer
      Date/Time 04 Dec 2026 14:22
      Reference No TNG202612049981234
    `;

    const summary = buildOcrSummary({
      rawText: tngText,
      sourceKind: 'image_ocr',
      config: DEFAULT_CONFIG,
      expectedDueSen: 57230,
    });

    expect(summary.amountSen).toBe(30000);
    expect(summary.amountMatchStatus).toBe('PARTIAL');
    expect(summary.differenceSen).toBe(-27230);
    expect(summary.remainingAfterPaymentSen).toBe(27230);
    expect(summary.payeeMatchStatus).toBe('MATCH');
    expect(summary.detectedBank).toBe("Touch 'n Go");
    expect(summary.referenceId).toBe('TNG202612049981234');
    expect(summary.warnings.some((w) => w.includes('Partial payment detected'))).toBe(true);
    expect(summary.warnings.some((w) => w.includes('RM 272.30'))).toBe(true);
  });

  it('detects overpayment credit cleanly', () => {
    const overpayText = `
      CIMB Clicks
      Successful
      Transfer Amount: RM 600.00
      Beneficiary Name: MUHAMMAD ARYAN AARES
      Beneficiary Bank: CIMB
      Date: 05 Dec 2026
    `;

    const summary = buildOcrSummary({
      rawText: overpayText,
      sourceKind: 'image_ocr',
      config: DEFAULT_CONFIG,
      expectedDueSen: 57230,
    });

    expect(summary.amountSen).toBe(60000);
    expect(summary.amountMatchStatus).toBe('OVERPAY');
    expect(summary.differenceSen).toBe(2770);
    expect(summary.remainingAfterPaymentSen).toBe(-2770);
    expect(summary.warnings.some((w) => w.includes('Overpayment detected'))).toBe(true);
  });
});

describe('Malaysian payee fuzzy matching, truncation & distinctiveness weighting', () => {
  it('normalizes Malay titles, patronymics, and MOHD/MUHD/MD abbreviations', () => {
    expect(normalizeMalayName('En. Mohd Aryan bin Aares')).toEqual(['MUHAMMAD', 'ARYAN', 'AARES']);
    expect(normalizeMalayName('MUHD ARYAN AARES')).toEqual(['MUHAMMAD', 'ARYAN', 'AARES']);
    expect(normalizeMalayName('Mr. Md Aryan A/L Aares')).toEqual(['MUHAMMAD', 'ARYAN', 'AARES']);
  });

  it('returns PARTIAL_TRUNCATED for bank-truncated "MUHAMMAD ARYAN A"', () => {
    const direct = comparePayeeNames('MUHAMMAD ARYAN A', 'Muhammad Aryan Aares');
    expect(direct.status).toBe('PARTIAL_TRUNCATED');

    const parsed = parseReceiptText(
      `
        Public Bank
        Status: Successful
        Amount: RM 400.00
        Recipient's DuitNow ID/Account: 1234567890/MUHAMMAD ARYAN A
        Recipient Bank: CIMB Bank
      `,
      { ...DEFAULT_CONFIG, bankAccountLast4: undefined },
    );

    expect(parsed.payeeNameExtracted).toBe('MUHAMMAD ARYAN A');
    expect(parsed.payeeMatchStatus).toBe('PARTIAL_TRUNCATED');
  });

  it('STRICTLY returns MISMATCH (never MATCH) for wrong payee sharing common first name "MUHAMMAD HAKIM"', () => {
    const direct = comparePayeeNames('MUHAMMAD HAKIM', 'Muhammad Aryan Aares');
    expect(direct.status).toBe('MISMATCH');
    expect(direct.score).toBeLessThan(0.2);

    const summary = buildOcrSummary({
      rawText: `
        CIMB OCTO
        Successful
        Transfer Amount: RM 572.30
        Recipient Name: MUHAMMAD HAKIM
        Recipient Bank: CIMB Bank
        Date: 03 Dec 2026
      `,
      sourceKind: 'image_ocr',
      config: DEFAULT_CONFIG,
      expectedDueSen: 57230,
    });

    expect(summary.payeeNameExtracted).toBe('MUHAMMAD HAKIM');
    expect(summary.payeeMatchStatus).toBe('MISMATCH');
    expect(summary.warnings.some((w) => w.includes('Recipient name mismatch'))).toBe(true);
  });

  it('returns MISMATCH when a conflicting surname appears ("MUHAMMAD ARYAN HAKIM")', () => {
    expect(comparePayeeNames('MUHAMMAD ARYAN HAKIM', 'Muhammad Aryan Aares').status).toBe('MISMATCH');
  });

  it('matches Malay abbreviation "MOHD ARYAN BIN AARES" and alias "ARYAN AARES"', () => {
    expect(comparePayeeNames('MOHD ARYAN BIN AARES', 'Muhammad Aryan Aares').status).toBe('MATCH');
    expect(comparePayeeNames('ARYAN AARES', 'Muhammad Aryan Aares').status).toBe('MATCH');
  });
});

describe('Failed transaction status, unreadable amounts, old dates & duplicate detection', () => {
  it('flags Failed / Unsuccessful / Pending / Gagal receipts with a high-priority warning', () => {
    for (const statusLine of [
      'Status: Failed',
      'Transaction Unsuccessful',
      'Payment Pending',
      'Transaksi Gagal',
      'Scheduled Transfer',
    ]) {
      const summary = buildOcrSummary({
        rawText: `
          CIMB OCTO
          ${statusLine}
          Transfer Amount: RM 572.30
          Recipient Name: MUHAMMAD ARYAN AARES
          Recipient Bank: CIMB
        `,
        sourceKind: 'image_ocr',
        config: DEFAULT_CONFIG,
        expectedDueSen: 57230,
      });

      expect(summary.transactionStatus).toBe('FAILED_OR_PENDING');
      expect(summary.warnings.some((w) => w.includes('failed, pending, or scheduled'))).toBe(true);
    }
  });

  it('returns UNREADABLE when receipt only has distractors and no valid transfer amount', () => {
    const summary = buildOcrSummary({
      rawText: `
        Maybank2u
        Service Charge: RM 0.00
        Available Balance: RM 950.00
        Recipient Name: MUHAMMAD ARYAN AARES
      `,
      sourceKind: 'image_ocr',
      config: DEFAULT_CONFIG,
      expectedDueSen: 57230,
    });

    expect(summary.amountSen).toBeNull();
    expect(summary.amountConfidence).toBe('none');
    expect(summary.amountMatchStatus).toBe('UNREADABLE');
    expect(summary.differenceSen).toBeNull();
    expect(summary.warnings.some((w) => w.includes('Could not reliably read'))).toBe(true);
  });

  it('detects duplicate receipts by fileSha256 OR normalized referenceId and ignores REJECTED submissions', () => {
    const existing: DuplicateCheckRecord[] = [
      {
        id: 'sub-confirmed',
        status: 'CONFIRMED_FULL',
        fileSha256: 'deadbeef001122',
        referenceId: '20261203-CIBBMYKL-010ORM48291042',
        cycleId: '2026-12',
        tenantName: 'Atie',
        submittedAt: '2026-12-03T10:00:00.000Z',
      },
      {
        id: 'sub-rejected',
        status: 'REJECTED',
        fileSha256: 'rejectedhash999',
        referenceId: 'REJ999888777',
        cycleId: '2026-12',
        tenantName: 'Dannish',
        submittedAt: '2026-12-03T11:00:00.000Z',
      },
    ];

    // Exact file hash duplicate
    const byHash = detectDuplicateSubmission(
      { fileSha256: 'DEADBEEF001122', referenceId: 'DIFFREF999' },
      existing,
    );
    expect(byHash.isDuplicate).toBe(true);
    expect(byHash.matchType).toBe('FILE_HASH');
    expect(byHash.matchedSubmissionId).toBe('sub-confirmed');

    // Normalized Reference ID duplicate (different screenshot of same transfer)
    const byRef = detectDuplicateSubmission(
      { fileSha256: 'brandnewhash', referenceId: '20261203CIBBMYKL010ORM48291042' },
      existing,
    );
    expect(byRef.isDuplicate).toBe(true);
    expect(byRef.matchType).toBe('REFERENCE_ID');

    // Both hash and Ref ID match
    const byBoth = detectDuplicateSubmission(
      { fileSha256: 'deadbeef001122', referenceId: '20261203CIBBMYKL010ORM48291042' },
      existing,
    );
    expect(byBoth.isDuplicate).toBe(true);
    expect(byBoth.matchType).toBe('BOTH');

    // Prior REJECTED submission is ignored so tenant can cleanly re-upload
    const afterReject = detectDuplicateSubmission(
      { fileSha256: 'rejectedhash999', referenceId: 'REJ999888777' },
      existing,
    );
    expect(afterReject.isDuplicate).toBe(false);
    expect(afterReject.matchType).toBe('NONE');

    // End-to-end duplicate warning inside buildOcrSummary
    const dupSummary = buildOcrSummary({
      rawText: `
        CIMB OCTO
        Successful
        Transfer Amount: RM 572.30
        Recipient Name: MUHAMMAD ARYAN AARES
        Recipient Bank: CIMB
        Reference No.: 20261203CIBBMYKL010ORM48291042
        Date: 03 Dec 2026
      `,
      sourceKind: 'image_ocr',
      config: DEFAULT_CONFIG,
      expectedDueSen: 57230,
      fileSha256: 'differenthash',
      existingSubmissions: existing,
    });
    expect(dupSummary.duplicateCheck.isDuplicate).toBe(true);
    expect(dupSummary.warnings.some((w) => w.includes('Possible duplicate receipt'))).toBe(true);
  });

  it('flags receipts dated more than 35 days before the billing cycle', () => {
    const oldReceipt = buildOcrSummary({
      rawText: `
        CIMB OCTO
        Successful
        Transfer Amount: RM 572.30
        Recipient Name: MUHAMMAD ARYAN AARES
        Recipient Bank: CIMB
        Date: 10 Oct 2026
      `,
      sourceKind: 'image_ocr',
      config: { ...DEFAULT_CONFIG, billingCycleId: '2026-12' },
      expectedDueSen: 57230,
    });

    expect(oldReceipt.transactionDateIso).toBe('2026-10-10');
    expect(oldReceipt.isOldReceipt).toBe(true);
    expect(oldReceipt.warnings.some((w) => w.includes('more than 35 days'))).toBe(true);
  });

  it('uses expectedDueSen strictly as a tie-breaker between competing unlabeled amounts and boosts truncated payee via account last 4', () => {
    const ambiguousText = `
      DuitNow Transfer
      RM 400.00
      RM 572.30
      Recipient Name: MUHAMMAD ARYAN A
      Account: ****4821
    `;

    const parsed = parseReceiptText(ambiguousText, {
      ...DEFAULT_CONFIG,
      expectedDueSen: 57230,
      bankAccountLast4: '4821',
    });

    expect(parsed.amountSen).toBe(57230);
    expect(parsed.payeeMatchStatus).toBe('MATCH');
    expect(parsed.payeeMatchedVia).toBe('account_last4');
  });
});

describe('OCR helper utilities — PDF row reconstruction, dark-mode inversion & PDF size validation', () => {
  it('reconstructs out-of-order PDF text items by y (±4pt) and sorted x with column separator', () => {
    const lines = reconstructPdfLines([
      { str: 'RM 30.00', x: 180, y: 500, width: 45 },
      { str: 'Amount:', x: 40, y: 502, width: 42 },
      { str: 'RM 79.89', x: 420, y: 501, width: 45 },
      { str: 'Available Balance:', x: 300, y: 500, width: 90 },
      { str: 'Maybank2u', x: 40, y: 600, width: 60 },
    ]);

    expect(lines).toBe('Maybank2u\nAmount: | RM 30.00 | Available Balance: | RM 79.89');
  });

  it('inverts dark-mode screenshot RGBA buffers (mean luminance < 128) and preserves light mode', () => {
    // 10x10 dark image (RGB 20,20,20) with a bright white pixel (240,240,240)
    const darkRgba = new Uint8ClampedArray(10 * 10 * 4);
    for (let i = 0; i < 100; i += 1) {
      const val = i === 55 ? 240 : 20;
      darkRgba[i * 4] = val;
      darkRgba[i * 4 + 1] = val;
      darkRgba[i * 4 + 2] = val;
      darkRgba[i * 4 + 3] = 255;
    }

    expect(computeCentralLuminance(darkRgba, 10, 10)).toBeLessThan(128);
    const darkRes = applyOcrImageTransform(darkRgba, 10, 10);
    expect(darkRes.wasInverted).toBe(true);
    // Inverted background becomes bright (>200), bright text becomes dark (<50)
    expect(darkRgba[0]).toBeGreaterThan(200);
    expect(darkRgba[55 * 4]).toBeLessThan(50);

    // 10x10 light image (RGB 245,245,245)
    const lightRgba = new Uint8ClampedArray(10 * 10 * 4).fill(245);
    const lightRes = applyOcrImageTransform(lightRgba, 10, 10);
    expect(lightRes.wasInverted).toBe(false);
  });

  it('round-trips base64 encoding and rejects oversized PDFs (> 680 KB) with clear error', async () => {
    const sample = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10, 255, 0, 128]);
    const b64 = uint8ArrayToBase64(sample);
    expect(Array.from(base64ToUint8Array(b64))).toEqual(Array.from(sample));

    const oversizedBytes = new Uint8Array(MAX_PDF_BYTES + 1024);
    oversizedBytes.set([37, 80, 68, 70, 45]); // %PDF-
    const bigPdf = new File([oversizedBytes], 'huge-statement.pdf', { type: 'application/pdf' });

    await expect(validatePdfForStorage(bigPdf)).rejects.toThrowError(ReceiptFileError);
    await expect(validatePdfForStorage(bigPdf)).rejects.toThrowError(/exceeds the 680 KB limit/i);

    const validPdf = new File([sample], 'cimb-receipt.pdf', { type: 'application/pdf' });
    const validated = await validatePdfForStorage(validPdf);
    expect(validated.wasCompressed).toBe(false);
    expect(validated.mimeType).toBe('application/pdf');
    expect(validated.sizeBytes).toBe(sample.byteLength);
  });
});

describe('OCR hardening — CIMB OCTO typos, patronymic names, multi-bank & pass merging', () => {
  it('parses the real IMG_9063 CIMB OCTO OCR output (typos, single-space To, date glitch)', () => {
    const raw = `
      CIMB CCTO
      Successful
      Transaction Summary
      MYR 572.90
      01)an 2027 11:28:57 AM
      OCTO Reference No. 251762323
      To MUHAMMAD ARYAN AARES BIN
      Destination Bank CIMB Bank
    `;
    const summary = buildOcrSummary({
      rawText: raw,
      sourceKind: 'image_ocr',
      config: { ...DEFAULT_CONFIG, billingCycleId: '2027-01' },
      expectedDueSen: 57290,
    });

    expect(summary.amountSen).toBe(57290);
    expect(summary.amountMatchStatus).toBe('EXACT_MATCH');
    expect(summary.transactionStatus).toBe('SUCCESS');
    expect(summary.payeeMatchStatus).toBe('MATCH');
    expect(summary.detectedBank).toBe('CIMB');
    expect(summary.bankMatched).toBe(true);
    expect(summary.referenceId).toBe('251762323');
    expect(summary.transactionDateIso).toBe('2027-01-01');
  });

  it('matches full legal Malaysian names with BIN/BINTI while rejecting a different first name', () => {
    const matchRes = comparePayeeNames(
      'MUHAMMAD ARYAN AARES BIN MUHAMMAD FAREZ',
      'Muhammad Aryan Aares',
    );
    expect(matchRes.status).toBe('MATCH');

    const mismatchRes = comparePayeeNames(
      'MUHAMMAD HAKIM BIN MUHAMMAD FAREZ',
      'Muhammad Aryan Aares',
    );
    expect(mismatchRes.status).toBe('MISMATCH');
  });

  it('handles split-line currency/amounts, OCR digit glitches, and dotted Malaysian dates', () => {
    const splitCurrency = parseReceiptText(
      `
        CIMB OCTO
        Successful
        MYR
        572.90
        To MUHAMMAD ARYAN AARES
        Date 01.01.2027
      `,
      DEFAULT_CONFIG,
    );
    expect(splitCurrency.amountSen).toBe(57290);
    expect(splitCurrency.transactionDateIso).toBe('2027-01-01');

    const summaryHeaderSplit = parseReceiptText(
      `
        DuitNow Transfer
        Successful
        Transaction Summary
        572.90
        To MUHAMMAD ARYAN AARES
      `,
      DEFAULT_CONFIG,
    );
    expect(summaryHeaderSplit.amountSen).toBe(57290);

    const typoDigit = parseReceiptText(
      `
        CIMB OCTO
        Successful
        Amount: MYR 572.9O
        To MUHAMMAD ARYAN AARES
      `,
      DEFAULT_CONFIG,
    );
    expect(typoDigit.amountSen).toBe(57290);
  });

  it('recognizes GXBank, Bank Islam (Transaksi Berjaya), Public Bank, RHB, Hong Leong & TNG', () => {
    const cases: Array<{ bank: string; expected: string; statusLine: string }> = [
      { bank: 'GXBank', expected: 'GXBank', statusLine: 'Transfer Successful' },
      { bank: 'Bank Islam', expected: 'Bank Islam', statusLine: 'Transaksi Berjaya' },
      { bank: 'Public Bank', expected: 'Public Bank', statusLine: 'Accepted for processing' },
      { bank: 'RHB Now', expected: 'RHB', statusLine: 'Comp1eted' },
      { bank: 'Hong Leong Connect', expected: 'Hong Leong', statusLine: 'Succesful' },
      { bank: "Touch 'n Go eWallet", expected: "Touch 'n Go", statusLine: 'Transferred' },
    ];

    for (const c of cases) {
      const parsed = parseReceiptText(
        `
          ${c.bank}
          ${c.statusLine}
          Amount: RM 572.90
          Recipient: MUHAMMAD ARYAN AARES
          Ref: 20270101ABC123
          Date: 01 Jan 2027
        `,
        DEFAULT_CONFIG,
      );
      expect(parsed.detectedBank).toBe(c.expected);
      expect(parsed.transactionStatus).toBe('SUCCESS');
      expect(parsed.amountSen).toBe(57290);
      expect(parsed.payeeMatchStatus).toBe('MATCH');
    }
  });

  it('merges complementary OCR passes and preserves FAILED_OR_PENDING safety-first', () => {
    const primary = parseReceiptText(
      `
        CIMB OCTO
        Successful
        MYR 572.90
      `,
      DEFAULT_CONFIG,
    );
    const secondary = parseReceiptText(
      `
        To MUHAMMAD ARYAN AARES
        OCTO Reference No. 251762323
        01 Jan 2027
      `,
      DEFAULT_CONFIG,
    );
    const merged = mergeParsedReceipts(primary, secondary);
    expect(merged.amountSen).toBe(57290);
    expect(merged.detectedBank).toBe('CIMB');
    expect(merged.transactionStatus).toBe('SUCCESS');
    expect(merged.payeeMatchStatus).toBe('MATCH');
    expect(merged.referenceId).toBe('251762323');
    expect(merged.transactionDateIso).toBe('2027-01-01');

    const failedSecondary = parseReceiptText('Status: Pending verification', DEFAULT_CONFIG);
    const mergedFailed = mergeParsedReceipts(primary, failedSecondary);
    expect(mergedFailed.transactionStatus).toBe('FAILED_OR_PENDING');
  });

  it('keeps currency token attached to digits with a space in PDF line reconstruction', () => {
    const lines = reconstructPdfLines([
      { str: 'MYR', x: 100, y: 500, width: 24, height: 14 },
      { str: '572.90', x: 132, y: 500, width: 40, height: 14 },
      { str: 'Status', x: 100, y: 460, width: 35, height: 12 },
      { str: 'Successful', x: 240, y: 460, width: 55, height: 12 },
    ]);
    expect(lines).toBe('MYR 572.90\nStatus | Successful');
  });
});
