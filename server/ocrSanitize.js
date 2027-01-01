/**
 * Shared server-side OCR sanitization & duplicate-detection helpers
 * used by both public submission creation and admin receipt re-scan routes.
 */

export function normalizeRefId(ref) {
  if (typeof ref !== 'string') return null;
  const cleaned = ref.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return cleaned.length >= 6 ? cleaned : null;
}

/**
 * Sanitizes client OCR output for server-only `payment_submission_private/{id}`.
 * Deliberately drops `rawTextSnippet` and `amountCandidates` (never persisted to Firestore).
 */
export function sanitizePrivateOcrResult(raw, duplicateCheck) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const warnings = Array.isArray(src.warnings)
    ? src.warnings
        .filter((w) => typeof w === 'string' && w.trim().length > 0)
        .map((w) => w.trim().slice(0, 240))
        .slice(0, 20)
    : [];

  if (duplicateCheck.isDuplicate) {
    const hasDupWarning = warnings.some((w) => /duplicate/i.test(w));
    if (!hasDupWarning) {
      const targetDesc = duplicateCheck.matchedTenantName
        ? ` (${duplicateCheck.matchedTenantName}, ${duplicateCheck.matchedCycleId || 'earlier'})`
        : '';
      warnings.unshift(
        `Possible duplicate receipt detected (${duplicateCheck.matchType})${targetDesc}. Admin will verify manually.`,
      );
    }
  }

  const normalizedReferenceId =
    normalizeRefId(src.normalizedReferenceId) || normalizeRefId(src.referenceId);

  return {
    sourceKind:
      src.sourceKind === 'pdf_text' ||
      src.sourceKind === 'pdf_canvas_ocr' ||
      src.sourceKind === 'image_ocr'
        ? src.sourceKind
        : 'image_ocr',
    expectedDueSen: Number.isFinite(src.expectedDueSen) ? Math.round(src.expectedDueSen) : 0,
    amountSen: Number.isFinite(src.amountSen) ? Math.round(src.amountSen) : null,
    amountConfidence: ['high', 'medium', 'low', 'none'].includes(src.amountConfidence)
      ? src.amountConfidence
      : 'none',
    // Never persist raw OCR receipt dumps or line-by-line candidate text
    amountCandidates: [],
    amountMatchStatus: ['EXACT_MATCH', 'PARTIAL', 'OVERPAY', 'UNREADABLE'].includes(
      src.amountMatchStatus,
    )
      ? src.amountMatchStatus
      : 'UNREADABLE',
    differenceSen: Number.isFinite(src.differenceSen) ? Math.round(src.differenceSen) : null,
    remainingAfterPaymentSen: Number.isFinite(src.remainingAfterPaymentSen)
      ? Math.round(src.remainingAfterPaymentSen)
      : null,
    transactionStatus: ['SUCCESS', 'FAILED_OR_PENDING', 'UNKNOWN'].includes(src.transactionStatus)
      ? src.transactionStatus
      : 'UNKNOWN',
    statusKeywordsMatched: Array.isArray(src.statusKeywordsMatched)
      ? src.statusKeywordsMatched.slice(0, 10).map((k) => String(k).slice(0, 60))
      : [],
    payeeNameExtracted:
      typeof src.payeeNameExtracted === 'string' && src.payeeNameExtracted.trim()
        ? src.payeeNameExtracted.trim().slice(0, 160)
        : null,
    payeeMatchStatus: ['MATCH', 'PARTIAL_TRUNCATED', 'MISMATCH', 'NOT_FOUND'].includes(
      src.payeeMatchStatus,
    )
      ? src.payeeMatchStatus
      : 'NOT_FOUND',
    payeeMatchScore: Number.isFinite(src.payeeMatchScore)
      ? Math.max(0, Math.min(1, Number(src.payeeMatchScore)))
      : 0,
    payeeMatchedVia: ['name', 'alias', 'account_last4', 'none'].includes(src.payeeMatchedVia)
      ? src.payeeMatchedVia
      : 'none',
    detectedBank:
      typeof src.detectedBank === 'string' && src.detectedBank.trim()
        ? src.detectedBank.trim().slice(0, 60)
        : null,
    bankMatched: typeof src.bankMatched === 'boolean' ? src.bankMatched : null,
    referenceId:
      typeof src.referenceId === 'string' && src.referenceId.trim()
        ? src.referenceId.trim().slice(0, 80)
        : null,
    normalizedReferenceId,
    transactionDateIso:
      typeof src.transactionDateIso === 'string' && src.transactionDateIso.trim()
        ? src.transactionDateIso.trim().slice(0, 32)
        : null,
    transactionDateRaw:
      typeof src.transactionDateRaw === 'string' && src.transactionDateRaw.trim()
        ? src.transactionDateRaw.trim().slice(0, 64)
        : null,
    rawTextSnippet: '',
    duplicateCheck,
    isOldReceipt: Boolean(src.isOldReceipt),
    warnings,
    needsManualReview: true,
    scannedAt:
      typeof src.scannedAt === 'string' && src.scannedAt.trim()
        ? src.scannedAt.trim()
        : new Date().toISOString(),
  };
}

export function buildPublicOcrSummaryBadge(ocrResult) {
  return {
    amountMatchStatus: ocrResult.amountMatchStatus,
    payeeMatchStatus: ocrResult.payeeMatchStatus,
    transactionStatus: ocrResult.transactionStatus,
    isDuplicate: Boolean(ocrResult.duplicateCheck?.isDuplicate),
    warningCount: Array.isArray(ocrResult.warnings) ? ocrResult.warnings.length : 0,
  };
}

/**
 * Checks a candidate file SHA-256 and normalized reference ID against active
 * (non-REJECTED, non-REVERSED) submissions stored in Firestore.
 */
export async function detectServerDuplicate({
  db,
  collections,
  fileSha256,
  incomingRefId,
  excludeSubmissionId,
}) {
  const incomingRef = normalizeRefId(incomingRefId);
  const [publicSubsSnap, privateSubsSnap] = await Promise.all([
    db.collection(collections.PAYMENT_SUBMISSIONS).get(),
    db.collection(collections.PAYMENT_SUBMISSION_PRIVATE).get(),
  ]);

  const privateById = new Map();
  for (const d of privateSubsSnap.docs) {
    privateById.set(d.id, d.data());
  }

  let hashMatch = null;
  let refMatch = null;

  for (const docSnap of publicSubsSnap.docs) {
    if (excludeSubmissionId && docSnap.id === excludeSubmissionId) {
      continue;
    }
    const pub = docSnap.data();
    if (!pub || pub.status === 'REJECTED' || pub.status === 'REVERSED') {
      continue;
    }

    const priv = privateById.get(docSnap.id) || {};
    const existingSha = priv.fileSha256 || pub.fileSha256 || '';
    const existingRef =
      normalizeRefId(priv.ocrResult?.normalizedReferenceId) ||
      normalizeRefId(priv.ocrResult?.referenceId) ||
      normalizeRefId(pub.ocrResult?.normalizedReferenceId) ||
      normalizeRefId(pub.ocrResult?.referenceId);

    if (!hashMatch && fileSha256 && existingSha && existingSha === fileSha256) {
      hashMatch = { id: docSnap.id, ...pub };
    }

    if (incomingRef && !refMatch && existingRef && existingRef === incomingRef) {
      refMatch = { id: docSnap.id, ...pub };
    }
  }

  if (hashMatch && refMatch) {
    return {
      isDuplicate: true,
      matchType: 'BOTH',
      matchedSubmissionId: hashMatch.id,
      matchedCycleId: hashMatch.cycleId ?? null,
      matchedTenantName: hashMatch.tenantName ?? null,
      matchedSubmittedAt: hashMatch.submittedAt ?? null,
    };
  }
  if (hashMatch) {
    return {
      isDuplicate: true,
      matchType: 'FILE_HASH',
      matchedSubmissionId: hashMatch.id,
      matchedCycleId: hashMatch.cycleId ?? null,
      matchedTenantName: hashMatch.tenantName ?? null,
      matchedSubmittedAt: hashMatch.submittedAt ?? null,
    };
  }
  if (refMatch) {
    return {
      isDuplicate: true,
      matchType: 'REFERENCE_ID',
      matchedSubmissionId: refMatch.id,
      matchedCycleId: refMatch.cycleId ?? null,
      matchedTenantName: refMatch.tenantName ?? null,
      matchedSubmittedAt: refMatch.submittedAt ?? null,
    };
  }
  return {
    isDuplicate: false,
    matchType: 'NONE',
    matchedSubmissionId: null,
    matchedCycleId: null,
    matchedTenantName: null,
    matchedSubmittedAt: null,
  };
}
