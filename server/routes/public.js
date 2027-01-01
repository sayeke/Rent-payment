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
  buildPublicOcrSummaryBadge,
  detectServerDuplicate,
  normalizeRefId,
  sanitizePrivateOcrResult,
} from '../ocrSanitize.js';
import {
  buildReceiptNotificationPayload,
  sendAdminPushNotification,
} from '../notifications.js';
import {
  resolveTenantFromQuickUpload,
  validateQuickUploadRequestKey,
} from '../quickUpload.js';
import {
  ALLOWED_RECEIPT_MIMES,
  deleteBinaryFileIfExists,
  detectReceiptMimeFromMagicBytes,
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

    const duplicateCheck = await detectServerDuplicate({
      db,
      collections: COLLECTIONS,
      fileSha256: savedFile.sha256,
      incomingRefId: incomingRef,
    });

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

    try {
      await sendAdminPushNotification(
        buildReceiptNotificationPayload({
          submission: publicSubmission,
          ocrResult,
          cycleLabel: cycleSnap.data()?.label || cycleId,
        }),
      );
    } catch (notifyErr) {
      console.error('[push] Failed to send receipt notification:', notifyErr);
    }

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

// ============================================================================
// WhatsApp Quick Upload Endpoints (Authenticated by X-Upload-Key)
// ============================================================================

function sendQuickUploadError(res, status, message, code) {
  return res.status(status).json({
    ok: false,
    error: message,
    message,
    ...(code ? { code } : {}),
  });
}

function extFromMime(mimeType) {
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  return 'jpg';
}

router.get('/quick-upload/tenants', async (req, res, next) => {
  try {
    const auth = await validateQuickUploadRequestKey(req);
    if (!auth.ok) {
      return sendQuickUploadError(res, auth.status, auth.error, 'UNAUTHORIZED');
    }

    const [tenantsSnap, cyclesSnap] = await Promise.all([
      db.collection(COLLECTIONS.TENANTS).get(),
      db.collection(COLLECTIONS.CYCLES).get(),
    ]);

    const activeTenants = sortTenants(
      tenantsSnap.docs
        .map((d) => toPublicTenant(d.id, d.data()))
        .filter((t) => t.status === 'active'),
    );

    if (req.query.format === 'lines') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(activeTenants.map((t) => t.name).join('\n'));
    }

    const cycles = cyclesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const activeCycleId = resolveActiveCycleId(cycles);
    const activeCycle = cycles.find((c) => c.id === activeCycleId) || null;

    return res.json({
      ok: true,
      tenants: activeTenants.map((t) => ({ id: t.id, name: t.name })),
      names: activeTenants.map((t) => t.name),
      activeCycleId,
      activeCycleLabel: activeCycle?.label || activeCycleId || '',
    });
  } catch (err) {
    return next(err);
  }
});

const rawBinaryParser = express.raw({
  type: (req) => !req.is('application/json'),
  limit: '2mb',
});

router.post('/quick-upload', rawBinaryParser, async (req, res, next) => {
  let savedFileId = null;

  try {
    const auth = await validateQuickUploadRequestKey(req);
    if (!auth.ok) {
      return sendQuickUploadError(res, auth.status, auth.error, 'UNAUTHORIZED');
    }

    const isBinary = Buffer.isBuffer(req.body);
    const jsonBody = !isBinary && req.body && typeof req.body === 'object' ? req.body : {};

    const rawTenant =
      req.get('x-tenant-name') ||
      req.get('x-tenant-id') ||
      (typeof req.query.tenant === 'string' ? req.query.tenant : '') ||
      (typeof jsonBody.tenantName === 'string' ? jsonBody.tenantName : '') ||
      (typeof jsonBody.tenantId === 'string' ? jsonBody.tenantId : '');

    if (!String(rawTenant).trim()) {
      return sendQuickUploadError(
        res,
        400,
        'Missing housemate name. Pass X-Tenant-Name header or ?tenant=Name.',
        'MISSING_TENANT',
      );
    }

    const [tenantsSnap, cyclesSnap] = await Promise.all([
      db.collection(COLLECTIONS.TENANTS).get(),
      db.collection(COLLECTIONS.CYCLES).get(),
    ]);

    const allTenants = sortTenants(tenantsSnap.docs.map((d) => toPublicTenant(d.id, d.data())));
    const tenant = resolveTenantFromQuickUpload(allTenants, rawTenant);
    if (!tenant) {
      return sendQuickUploadError(
        res,
        404,
        `Could not find housemate "${String(rawTenant).trim()}".`,
        'TENANT_NOT_FOUND',
      );
    }
    if (tenant.status !== 'active') {
      return sendQuickUploadError(
        res,
        403,
        `${tenant.name} is marked as moved out and cannot receive new receipts.`,
        'TENANT_INACTIVE',
      );
    }

    const cycles = cyclesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const requestedCycleId =
      req.get('x-cycle-id') ||
      (typeof req.query.cycleId === 'string' ? req.query.cycleId : '') ||
      (typeof jsonBody.cycleId === 'string' ? jsonBody.cycleId : '');
    const cycleId = requestedCycleId.trim() || resolveActiveCycleId(cycles);
    const cycle = cycles.find((c) => c.id === cycleId);
    if (!cycle) {
      return sendQuickUploadError(
        res,
        404,
        `Billing cycle "${cycleId || 'active'}" not found.`,
        'CYCLE_NOT_FOUND',
      );
    }

    let fileBuffer = null;
    let fileBase64 = null;
    let mimeType = '';
    let fileName = '';

    if (isBinary) {
      fileBuffer = req.body;
      const detectedMime = detectReceiptMimeFromMagicBytes(fileBuffer);
      const headerMime = String(req.get('x-file-mime') || req.get('content-type') || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      mimeType =
        detectedMime ||
        (headerMime && headerMime !== 'application/octet-stream' ? headerMime : '');
      if (!mimeType) {
        return sendQuickUploadError(
          res,
          400,
          'Unsupported file format. Please share a JPEG, PNG, WebP image, or PDF receipt.',
          'UNSUPPORTED_MIME',
        );
      }
      const headerFileName = req.get('x-file-name') || '';
      fileName = headerFileName.trim() || `whatsapp-receipt.${extFromMime(mimeType)}`;
    } else if (typeof jsonBody.fileBase64 === 'string' && jsonBody.fileBase64.trim()) {
      fileBase64 = jsonBody.fileBase64;
      mimeType = String(jsonBody.mimeType || '').trim().toLowerCase();
      if (!mimeType || mimeType === 'application/octet-stream') {
        const cleaned = fileBase64.includes(',') ? fileBase64.split(',').pop() : fileBase64;
        const previewBuf = Buffer.from(String(cleaned || '').trim(), 'base64');
        mimeType = detectReceiptMimeFromMagicBytes(previewBuf) || '';
      }
      fileName =
        typeof jsonBody.fileName === 'string' && jsonBody.fileName.trim()
          ? jsonBody.fileName.trim()
          : `whatsapp-receipt.${extFromMime(mimeType || 'image/jpeg')}`;
    } else {
      return sendQuickUploadError(
        res,
        400,
        'No receipt file received. In Shortcuts, set Request Body to File.',
        'EMPTY_FILE',
      );
    }

    const savedFile = await saveBinaryFile({
      kind: 'payment_receipt',
      fileName,
      mimeType,
      fileBuffer,
      fileBase64,
      tenantId: tenant.id,
      cycleId,
      allowedMimes: ALLOWED_RECEIPT_MIMES,
    });
    savedFileId = savedFile.id;

    const duplicateCheck = await detectServerDuplicate({
      db,
      collections: COLLECTIONS,
      fileSha256: savedFile.sha256,
      incomingRefId: null,
    });

    const now = new Date().toISOString();
    const ocrResult = sanitizePrivateOcrResult(
      {
        sourceKind: savedFile.mimeType === 'application/pdf' ? 'pdf_text' : 'image_ocr',
        expectedDueSen: 0,
        amountSen: null,
        amountConfidence: 'none',
        amountMatchStatus: 'UNREADABLE',
        transactionStatus: 'UNKNOWN',
        payeeMatchStatus: 'NOT_FOUND',
        payeeMatchScore: 0,
        payeeMatchedVia: 'none',
        warnings: [
          'Uploaded via WhatsApp shortcut — scan will run automatically when opened in Admin Receipts.',
        ],
        needsManualReview: true,
        scannedAt: now,
      },
      duplicateCheck,
    );
    const ocrSummaryBadge = buildPublicOcrSummaryBadge(ocrResult);

    const subRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSIONS).doc();
    const privRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSION_PRIVATE).doc(subRef.id);

    // STRICT INVARIANT: Quick upload NEVER auto-confirms. Always PENDING_REVIEW + confirmedAmountSen: 0.
    const publicSubmission = stripUndefined({
      id: subRef.id,
      cycleId,
      tenantId: tenant.id,
      tenantName: tenant.name,
      status: 'PENDING_REVIEW',
      hasReceiptFile: true,
      ocrSummaryBadge,
      declaredAmountSen: null,
      confirmedAmountSen: 0,
      ledgerTransactionId: null,
      rejectionReasonCode: null,
      rejectionNote: null,
      reviewedBy: null,
      reviewedAt: null,
      submittedAt: now,
      updatedAt: now,
    });

    const privateSubmission = stripUndefined({
      submissionId: subRef.id,
      cycleId,
      tenantId: tenant.id,
      receiptFileId: savedFile.id,
      fileName: savedFile.fileName,
      mimeType: savedFile.mimeType,
      fileSizeBytes: savedFile.sizeBytes,
      fileSha256: savedFile.sha256,
      tenantNote: 'Uploaded from WhatsApp shortcut',
      ocrResult,
      ocrPending: true,
      reviewedByEmail: null,
      createdAt: now,
      updatedAt: now,
    });

    const batch = db.batch();
    batch.set(subRef, publicSubmission);
    batch.set(privRef, privateSubmission);
    await batch.commit();
    savedFileId = null;

    const cycleLabel = cycle.label || cycleId;
    const host = req.get('x-forwarded-host') || req.get('host') || 'rent-payment-7bj3rajp3q-as.a.run.app';
    const proto = host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https';
    const reviewUrl = `${proto}://${host}/admin/receipts?submission=${encodeURIComponent(subRef.id)}`;

    try {
      await sendAdminPushNotification(
        buildReceiptNotificationPayload({
          submission: publicSubmission,
          ocrResult,
          cycleLabel,
        }),
      );
    } catch (notifyErr) {
      console.error('[push] Failed to send quick-upload notification:', notifyErr);
    }

    return res.status(201).json({
      ok: true,
      submissionId: subRef.id,
      tenantName: tenant.name,
      cycleId,
      cycleLabel,
      reviewUrl,
      message: `Uploaded receipt for ${tenant.name} (${cycleLabel}). Open Admin Receipts to scan & confirm.`,
    });
  } catch (err) {
    if (savedFileId) {
      await deleteBinaryFileIfExists(savedFileId);
    }
    if (err instanceof StorageValidationError) {
      return sendQuickUploadError(res, err.status, err.message, err.code);
    }
    return next(err);
  }
});

export default router;
