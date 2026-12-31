import express from 'express';
import { ensureBootstrapped, resolveActiveCycleId } from '../bootstrap.js';
import {
  COLLECTIONS,
  db,
  firebaseConfig,
  mergePaymentSubmission,
  stripUndefined,
  toPublicPaymentSubmission,
  toPublicTenant,
  verifyBearerAdminToken,
  verifyTenantToken,
} from '../firebaseAdmin.js';
import {
  ALLOWED_RECEIPT_MIMES,
  deleteBinaryFileIfExists,
  readBinaryFile,
  saveBinaryFile,
  StorageValidationError,
} from '../storage.js';

const router = express.Router();

function sortTenants(items) {
  return [...items].sort((a, b) => {
    if ((a.sortOrder ?? 0) !== (b.sortOrder ?? 0)) {
      return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
    }
    return a.name.localeCompare(b.name);
  });
}

function sortFixedBills(items) {
  return [...items].sort((a, b) => {
    if ((a.sortOrder ?? 0) !== (b.sortOrder ?? 0)) {
      return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
    }
    return a.label.localeCompare(b.label);
  });
}

function sortBillItems(items) {
  return [...items].sort((a, b) => {
    if ((a.sortOrder ?? 0) !== (b.sortOrder ?? 0)) {
      return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
    }
    return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
  });
}

function sortDescByTime(items, key = 'createdAt') {
  return [...items].sort((a, b) => String(b[key] || '').localeCompare(String(a[key] || '')));
}

function normalizeRefId(ref) {
  if (typeof ref !== 'string') return null;
  const cleaned = ref.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return cleaned.length >= 6 ? cleaned : null;
}

/**
 * Sanitizes client OCR output for server-only `payment_submission_private/{id}`.
 * Deliberately drops `rawTextSnippet` and `amountCandidates` (never persisted to Firestore).
 */
function sanitizePrivateOcrResult(raw, duplicateCheck) {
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

function buildPublicOcrSummaryBadge(ocrResult) {
  return {
    amountMatchStatus: ocrResult.amountMatchStatus,
    payeeMatchStatus: ocrResult.payeeMatchStatus,
    transactionStatus: ocrResult.transactionStatus,
    isDuplicate: Boolean(ocrResult.duplicateCheck?.isDuplicate),
    warningCount: Array.isArray(ocrResult.warnings) ? ocrResult.warnings.length : 0,
  };
}

// ============================================================================
// GET /api/health
// ============================================================================

router.get('/health', (_req, res) => {
  res.json({
    ok: true,
    databaseId: firebaseConfig.firestoreDatabaseId,
    timestamp: new Date().toISOString(),
  });
});

// ============================================================================
// GET /api/house/overview (Strictly Public-Safe, ZERO PII / Private Secrets)
// ============================================================================

router.get('/house/overview', async (_req, res, next) => {
  try {
    const { mergedHouse } = await ensureBootstrapped();

    const [
      cyclesSnap,
      tenantsSnap,
      fixedBillsSnap,
      billItemsSnap,
      submissionsSnap,
      ledgerSnap,
      depositsSnap,
    ] = await Promise.all([
      db.collection(COLLECTIONS.CYCLES).get(),
      db.collection(COLLECTIONS.TENANTS).get(),
      db.collection(COLLECTIONS.FIXED_BILLS).get(),
      db.collection(COLLECTIONS.BILL_ITEMS).get(),
      db.collection(COLLECTIONS.PAYMENT_SUBMISSIONS).get(),
      db.collection(COLLECTIONS.LEDGER_TRANSACTIONS).get(),
      db.collection(COLLECTIONS.DEPOSIT_TRANSACTIONS).get(),
    ]);

    const cycles = cyclesSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => String(b.id).localeCompare(String(a.id)));

    const tenants = sortTenants(tenantsSnap.docs.map((d) => toPublicTenant(d.id, d.data())));
    const fixedBills = sortFixedBills(
      fixedBillsSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    );
    const billItems = sortBillItems(billItemsSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
    const submissions = sortDescByTime(
      submissionsSnap.docs.map((d) => toPublicPaymentSubmission(d.id, d.data())),
      'submittedAt',
    );
    const ledgerTransactions = sortDescByTime(
      ledgerSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
      'createdAt',
    );
    const depositTransactions = sortDescByTime(
      depositsSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
      'createdAt',
    );

    const activeCycleId = resolveActiveCycleId(cycles);

    return res.json({
      house: mergedHouse,
      cycles,
      activeCycleId,
      tenants,
      fixedBills,
      billItems,
      submissions,
      ledgerTransactions,
      depositTransactions,
    });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// GET /api/house/payment-info (House DuitNow QR & Transfer Info for single shared link)
// ============================================================================

router.get('/house/payment-info', async (_req, res, next) => {
  try {
    const { mergedHouse } = await ensureBootstrapped();
    return res.json(mergedHouse);
  } catch (err) {
    return next(err);
  }
});

async function buildTenantPortalPayload(tenant, queryCycleId) {
  const { mergedHouse } = await ensureBootstrapped();
  const [cyclesSnap, publicSubsSnap, privateSubsSnap] = await Promise.all([
    db.collection(COLLECTIONS.CYCLES).get(),
    db.collection(COLLECTIONS.PAYMENT_SUBMISSIONS).get(),
    db.collection(COLLECTIONS.PAYMENT_SUBMISSION_PRIVATE).get(),
  ]);

  const cycles = cyclesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const requestedCycleId =
    typeof queryCycleId === 'string' && cycles.some((c) => c.id === queryCycleId)
      ? queryCycleId
      : null;
  const activeCycleId = requestedCycleId || resolveActiveCycleId(cycles);

  const privateById = new Map();
  for (const d of privateSubsSnap.docs) {
    privateById.set(d.id, d.data());
  }

  const submissions = sortDescByTime(
    publicSubsSnap.docs.map((d) =>
      mergePaymentSubmission({ id: d.id, ...d.data() }, privateById.get(d.id)),
    ),
    'submittedAt',
  );

  return {
    tenant,
    house: mergedHouse,
    activeCycleId,
    submissions,
  };
}

function slugifyTenantName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function resolveTenantByIdOrSlug(rawParam) {
  const needle = typeof rawParam === 'string' ? rawParam.trim() : '';
  if (!needle) return null;

  // 1. Direct document ID lookup
  const directSnap = await db.collection(COLLECTIONS.TENANTS).doc(needle).get();
  if (directSnap.exists) {
    return toPublicTenant(directSnap.id, directSnap.data());
  }

  // 2. Fallback: match by readable name slug (e.g. /tenant/danish or /tenant/danish-ab12)
  const lower = needle.toLowerCase();
  const needleSlug = slugifyTenantName(needle);
  if (!needleSlug) return null;

  const allSnap = await db.collection(COLLECTIONS.TENANTS).get();
  const all = allSnap.docs.map((d) => toPublicTenant(d.id, d.data()));

  // Collision-safe slug first
  const bySafeSlug = all.filter((t) => {
    const base = slugifyTenantName(t.name);
    if (!base) return false;
    const count = all.filter((other) => slugifyTenantName(other.name) === base).length;
    const safe = count <= 1 ? base : `${base}-${t.id.slice(0, 4).toLowerCase()}`;
    return safe.toLowerCase() === lower;
  });
  if (bySafeSlug.length > 0) {
    return bySafeSlug.find((t) => t.status === 'active') ?? bySafeSlug[0];
  }

  // Plain name slug fallback
  const byBaseSlug = all.filter((t) => slugifyTenantName(t.name) === needleSlug);
  if (byBaseSlug.length > 0) {
    return byBaseSlug.find((t) => t.status === 'active') ?? byBaseSlug[0];
  }

  return null;
}

// ============================================================================
// GET /api/tenants/:tenantId/portal (Single shared link — click name or slug)
// ============================================================================

router.get('/tenants/:tenantId/portal', async (req, res, next) => {
  try {
    const tenant = await resolveTenantByIdOrSlug(req.params.tenantId);
    if (!tenant) {
      return res.status(404).json({ error: 'Housemate not found.' });
    }

    const payload = await buildTenantPortalPayload(tenant, req.query.cycleId);
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// GET /api/tenant/:token/portal (Legacy link fallback for old bookmarks)
// ============================================================================

router.get('/tenant/:token/portal', async (req, res, next) => {
  try {
    const verified = await verifyTenantToken(req.params.token);

    if (!verified) {
      return res.status(404).json({
        error: 'This link is invalid or unavailable. Go back to the house page and tap your name.',
      });
    }

    const payload = await buildTenantPortalPayload(verified.tenant, req.query.cycleId);
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// GET /api/files/:fileId (House file streaming: utility bills, DuitNow QR, receipts)
// ============================================================================

router.get('/files/:fileId', async (req, res, next) => {
  try {
    const file = await readBinaryFile(req.params.fileId);
    if (!file) {
      return res.status(404).json({ error: 'File not found.' });
    }

    if (
      file.kind === 'utility_bill' ||
      file.kind === 'duitnow_qr' ||
      file.kind === 'payment_receipt'
    ) {
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('Content-Length', String(file.buffer.byteLength));
      res.setHeader('Content-Disposition', `inline; filename="${file.fileName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=300');
      return res.status(200).send(file.buffer);
    }

    return res.status(403).json({ error: 'Access denied.' });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// Shared Receipt Submission Handler
// ============================================================================

async function handleTenantReceiptSubmission(tenant, req, res, next) {
  let savedFileId = null;

  try {
    if (tenant.status !== 'active') {
      return res.status(403).json({
        error: 'This tenant profile has moved out and cannot submit new payment receipts.',
      });
    }

    const body = req.body || {};
    const cycleId = typeof body.cycleId === 'string' ? body.cycleId.trim() : '';
    if (!/^\d{4}-\d{2}$/.test(cycleId)) {
      return res.status(400).json({ error: 'Valid billing cycleId (YYYY-MM) is required.' });
    }

    const cycleSnap = await db.collection(COLLECTIONS.CYCLES).doc(cycleId).get();
    if (!cycleSnap.exists) {
      return res.status(404).json({ error: `Billing cycle ${cycleId} does not exist.` });
    }

    if (
      typeof body.fileName !== 'string' ||
      typeof body.mimeType !== 'string' ||
      typeof body.fileBase64 !== 'string'
    ) {
      return res
        .status(400)
        .json({ error: 'Receipt fileName, mimeType, and fileBase64 are required.' });
    }

    const explicitDeclaredSen =
      body.declaredAmountSen === null || body.declaredAmountSen === undefined
        ? null
        : Number.isFinite(body.declaredAmountSen) && Math.round(body.declaredAmountSen) >= 0
          ? Math.round(body.declaredAmountSen)
          : null;

    const tenantNote =
      typeof body.tenantNote === 'string' ? body.tenantNote.trim().slice(0, 500) : '';

    // 1. Store binary receipt file in `receipt_files` as native Firestore bytesValue (<= 700 KiB)
    const savedFile = await saveBinaryFile({
      kind: 'payment_receipt',
      fileName: body.fileName,
      mimeType: body.mimeType,
      fileBase64: body.fileBase64,
      tenantId: tenant.id,
      cycleId,
      allowedMimes: ALLOWED_RECEIPT_MIMES,
    });
    savedFileId = savedFile.id;

    // 2. Server-side duplicate detection against server-only `payment_submission_private`
    // cross-checked against active (non-REJECTED, non-REVERSED) status in `payment_submissions`.
    const incomingRef =
      normalizeRefId(body.ocrResult?.normalizedReferenceId) ||
      normalizeRefId(body.ocrResult?.referenceId);

    const [publicSubsSnap, privateSubsSnap] = await Promise.all([
      db.collection(COLLECTIONS.PAYMENT_SUBMISSIONS).get(),
      db.collection(COLLECTIONS.PAYMENT_SUBMISSION_PRIVATE).get(),
    ]);

    const privateById = new Map();
    for (const d of privateSubsSnap.docs) {
      privateById.set(d.id, d.data());
    }

    let hashMatch = null;
    let refMatch = null;

    for (const docSnap of publicSubsSnap.docs) {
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

      if (!hashMatch && existingSha && existingSha === savedFile.sha256) {
        hashMatch = { id: docSnap.id, ...pub };
      }

      if (incomingRef && !refMatch && existingRef && existingRef === incomingRef) {
        refMatch = { id: docSnap.id, ...pub };
      }
    }

    let duplicateCheck;
    if (hashMatch && refMatch) {
      duplicateCheck = {
        isDuplicate: true,
        matchType: 'BOTH',
        matchedSubmissionId: hashMatch.id,
        matchedCycleId: hashMatch.cycleId ?? null,
        matchedTenantName: hashMatch.tenantName ?? null,
        matchedSubmittedAt: hashMatch.submittedAt ?? null,
      };
    } else if (hashMatch) {
      duplicateCheck = {
        isDuplicate: true,
        matchType: 'FILE_HASH',
        matchedSubmissionId: hashMatch.id,
        matchedCycleId: hashMatch.cycleId ?? null,
        matchedTenantName: hashMatch.tenantName ?? null,
        matchedSubmittedAt: hashMatch.submittedAt ?? null,
      };
    } else if (refMatch) {
      duplicateCheck = {
        isDuplicate: true,
        matchType: 'REFERENCE_ID',
        matchedSubmissionId: refMatch.id,
        matchedCycleId: refMatch.cycleId ?? null,
        matchedTenantName: refMatch.tenantName ?? null,
        matchedSubmittedAt: refMatch.submittedAt ?? null,
      };
    } else {
      duplicateCheck = {
        isDuplicate: false,
        matchType: 'NONE',
        matchedSubmissionId: null,
        matchedCycleId: null,
        matchedTenantName: null,
        matchedSubmittedAt: null,
      };
    }

    const ocrResult = sanitizePrivateOcrResult(body.ocrResult, duplicateCheck);
    const ocrSummaryBadge = buildPublicOcrSummaryBadge(ocrResult);
    const declaredAmountSen = explicitDeclaredSen ?? ocrResult.amountSen ?? null;

    const now = new Date().toISOString();
    const subRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSIONS).doc();
    const privRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSION_PRIVATE).doc(subRef.id);

    // STRICT INVARIANT: OCR NEVER auto-confirms. Always PENDING_REVIEW + confirmedAmountSen: 0.
    // Public `payment_submissions/{id}` stores ONLY non-PII status summary fields.
    const publicSubmission = stripUndefined({
      id: subRef.id,
      cycleId,
      tenantId: tenant.id,
      tenantName: tenant.name,
      status: 'PENDING_REVIEW',
      hasReceiptFile: true,
      ocrSummaryBadge,
      declaredAmountSen,
      confirmedAmountSen: 0,
      ledgerTransactionId: null,
      rejectionReasonCode: null,
      rejectionNote: null,
      reviewedBy: null,
      reviewedAt: null,
      submittedAt: now,
      updatedAt: now,
    });

    // Server-only `payment_submission_private/{id}` stores receipt file refs & OCR details.
    const privateSubmission = stripUndefined({
      submissionId: subRef.id,
      cycleId,
      tenantId: tenant.id,
      receiptFileId: savedFile.id,
      fileName: savedFile.fileName,
      mimeType: savedFile.mimeType,
      fileSizeBytes: savedFile.sizeBytes,
      fileSha256: savedFile.sha256,
      ...(tenantNote ? { tenantNote } : {}),
      ocrResult,
      reviewedByEmail: null,
      createdAt: now,
      updatedAt: now,
    });

    const batch = db.batch();
    batch.set(subRef, publicSubmission);
    batch.set(privRef, privateSubmission);
    await batch.commit();
    savedFileId = null; // Successfully linked; do not clean up

    return res.status(201).json({
      submission: mergePaymentSubmission(publicSubmission, privateSubmission),
    });
  } catch (err) {
    if (savedFileId) {
      await deleteBinaryFileIfExists(savedFileId);
    }
    if (err instanceof StorageValidationError) {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    return next(err);
  }
}

// ============================================================================
// POST /api/tenants/:tenantId/submissions (Single shared link submission)
// ============================================================================

router.post('/tenants/:tenantId/submissions', async (req, res, next) => {
  try {
    const tenant = await resolveTenantByIdOrSlug(req.params.tenantId);
    if (!tenant) {
      return res.status(404).json({ error: 'Housemate not found.' });
    }

    return handleTenantReceiptSubmission(tenant, req, res, next);
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// POST /api/tenant/:token/submissions (Legacy fallback)
// ============================================================================

router.post('/tenant/:token/submissions', async (req, res, next) => {
  try {
    const verified = await verifyTenantToken(req.params.token);
    if (!verified) {
      return res.status(404).json({
        error: 'This link is invalid or unavailable. Go back to the house page and tap your name.',
      });
    }

    return handleTenantReceiptSubmission(verified.tenant, req, res, next);
  } catch (err) {
    return next(err);
  }
});

export default router;
