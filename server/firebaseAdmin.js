import fs from 'node:fs';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';

const configPath = new URL('../firebase-applet-config.json', import.meta.url);
export const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));

export const COLLECTIONS = Object.freeze({
  SETTINGS: 'settings',
  ADMIN_CONFIG: 'admin_config',
  TENANTS: 'tenants',
  TENANT_TOKENS: 'tenant_tokens',
  FIXED_BILLS: 'fixed_bills',
  CYCLES: 'cycles',
  BILL_ITEMS: 'bill_items',
  PAYMENT_SUBMISSIONS: 'payment_submissions',
  PAYMENT_SUBMISSION_PRIVATE: 'payment_submission_private',
  LEDGER_TRANSACTIONS: 'ledger_transactions',
  DEPOSIT_TRANSACTIONS: 'deposit_transactions',
  RECEIPT_FILES: 'receipt_files',
});

export const DEFAULT_ADMIN_EMAILS = Object.freeze(['aryanaares2005@gmail.com']);

export const adminApp =
  getApps().length > 0
    ? getApps()[0]
    : initializeApp({ projectId: firebaseConfig.projectId });

export const db = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);
export const adminAuth = getAuth(adminApp);

/**
 * Strips `undefined` keys recursively so Firestore never rejects optional omitted fields.
 */
export function stripUndefined(value) {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item));
  }
  if (
    value &&
    typeof value === 'object' &&
    !Buffer.isBuffer(value) &&
    !(value instanceof Uint8Array) &&
    !(value instanceof Date)
  ) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out;
  }
  return value;
}

/**
 * Projects a Tenant Firestore document to the public-safe `Tenant` shape (ZERO PII, ZERO tokens).
 */
export function toPublicTenant(id, data) {
  return {
    id,
    name: String(data.name ?? ''),
    ...(data.roomLabel ? { roomLabel: String(data.roomLabel) } : {}),
    baseRentSen: Number.isFinite(data.baseRentSen) ? Math.round(data.baseRentSen) : 0,
    isHouseLead: Boolean(data.isHouseLead),
    includeInDefaultSplits: data.includeInDefaultSplits !== false,
    status: data.status === 'moved_out' ? 'moved_out' : 'active',
    depositBalanceSen: Number.isFinite(data.depositBalanceSen)
      ? Math.round(data.depositBalanceSen)
      : 0,
    moveInDate: data.moveInDate ?? null,
    moveOutDate: data.moveOutDate ?? null,
    sortOrder: Number.isFinite(data.sortOrder) ? Math.round(data.sortOrder) : 0,
    createdAt: String(data.createdAt ?? ''),
    updatedAt: String(data.updatedAt ?? ''),
  };
}

/**
 * Projects a public `payment_submissions/{id}` doc to strictly non-PII status summary fields.
 * Never returns receiptFileId, fileName, fileSha256, tenantNote, ocrResult, or admin emails.
 */
export function toPublicPaymentSubmission(id, data) {
  const src = data || {};
  const badge = src.ocrSummaryBadge && typeof src.ocrSummaryBadge === 'object'
    ? {
        amountMatchStatus: src.ocrSummaryBadge.amountMatchStatus || 'UNREADABLE',
        payeeMatchStatus: src.ocrSummaryBadge.payeeMatchStatus || 'NOT_FOUND',
        transactionStatus: src.ocrSummaryBadge.transactionStatus || 'UNKNOWN',
        isDuplicate: Boolean(src.ocrSummaryBadge.isDuplicate),
        warningCount: Number.isFinite(src.ocrSummaryBadge.warningCount)
          ? Math.max(0, Math.round(src.ocrSummaryBadge.warningCount))
          : 0,
      }
    : undefined;

  return stripUndefined({
    id,
    cycleId: String(src.cycleId ?? ''),
    tenantId: String(src.tenantId ?? ''),
    tenantName: String(src.tenantName ?? ''),
    status: String(src.status ?? 'PENDING_REVIEW'),
    hasReceiptFile:
      typeof src.hasReceiptFile === 'boolean' ? src.hasReceiptFile : Boolean(src.receiptFileId),
    ...(badge ? { ocrSummaryBadge: badge } : {}),
    declaredAmountSen:
      typeof src.declaredAmountSen === 'number' && Number.isFinite(src.declaredAmountSen)
        ? Math.round(src.declaredAmountSen)
        : null,
    confirmedAmountSen: Number.isFinite(src.confirmedAmountSen)
      ? Math.round(src.confirmedAmountSen)
      : 0,
    ledgerTransactionId: src.ledgerTransactionId ?? null,
    rejectionReasonCode: src.rejectionReasonCode ?? null,
    rejectionNote: src.rejectionNote ?? null,
    reviewedBy: src.reviewedBy ? 'House Admin' : null,
    reviewedAt: src.reviewedAt ?? null,
    submittedAt: String(src.submittedAt ?? ''),
    updatedAt: String(src.updatedAt ?? ''),
  });
}

/**
 * Merges a public `payment_submissions/{id}` summary with its server-only
 * `payment_submission_private/{id}` details for authenticated Admin and Tenant portal responses.
 * Explicitly omits `reviewedByEmail` so personal admin emails never leave the server.
 */
export function mergePaymentSubmission(publicDoc, privateDoc) {
  const base = toPublicPaymentSubmission(publicDoc.id, publicDoc);
  const priv = privateDoc || {};
  const receiptFileId =
    typeof priv.receiptFileId === 'string'
      ? priv.receiptFileId
      : typeof publicDoc.receiptFileId === 'string'
        ? publicDoc.receiptFileId
        : '';

  return stripUndefined({
    ...base,
    hasReceiptFile: Boolean(receiptFileId),
    receiptFileId,
    fileName: typeof priv.fileName === 'string' ? priv.fileName : publicDoc.fileName || '',
    mimeType: typeof priv.mimeType === 'string' ? priv.mimeType : publicDoc.mimeType || '',
    fileSizeBytes: Number.isFinite(priv.fileSizeBytes)
      ? Math.round(priv.fileSizeBytes)
      : Number.isFinite(publicDoc.fileSizeBytes)
        ? Math.round(publicDoc.fileSizeBytes)
        : 0,
    fileSha256: typeof priv.fileSha256 === 'string' ? priv.fileSha256 : publicDoc.fileSha256 || '',
    ...(typeof priv.tenantNote === 'string' && priv.tenantNote
      ? { tenantNote: priv.tenantNote }
      : typeof publicDoc.tenantNote === 'string' && publicDoc.tenantNote
        ? { tenantNote: publicDoc.tenantNote }
        : {}),
    ...(priv.ocrResult
      ? { ocrResult: priv.ocrResult }
      : publicDoc.ocrResult
        ? { ocrResult: publicDoc.ocrResult }
        : {}),
    ...(typeof priv.ocrPending === 'boolean' ? { ocrPending: priv.ocrPending } : {}),
  });
}

/**
 * Reads the server-only admin email allowlist, auto-bootstrapping with DEFAULT_ADMIN_EMAILS if absent.
 */
export async function getAdminAllowlist() {
  const ref = db.collection(COLLECTIONS.ADMIN_CONFIG).doc('access');
  const snap = await ref.get();
  if (!snap.exists) {
    const now = new Date().toISOString();
    const initial = {
      adminEmails: [...DEFAULT_ADMIN_EMAILS],
      updatedAt: now,
    };
    await ref.set(initial, { merge: true });
    return initial.adminEmails;
  }
  const data = snap.data() || {};
  const list = Array.isArray(data.adminEmails) ? data.adminEmails : [...DEFAULT_ADMIN_EMAILS];
  return list
    .filter((e) => typeof e === 'string' && e.trim().length > 0)
    .map((e) => e.trim().toLowerCase());
}

/**
 * Extracts and cryptographically verifies a Firebase Auth Bearer ID token via Admin SDK
 * and checks `email_verified === true` against `admin_config/access.adminEmails`.
 */
export async function verifyBearerAdminToken(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return {
      ok: false,
      status: 401,
      error: 'Authentication required.',
    };
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    return {
      ok: false,
      status: 401,
      error: 'Authentication token is empty.',
    };
  }

  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(idToken);
  } catch {
    return {
      ok: false,
      status: 401,
      error: 'Invalid or expired authentication token.',
    };
  }

  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  const emailVerified = decoded.email_verified === true;
  if (!email || !emailVerified) {
    return {
      ok: false,
      status: 403,
      isAdmin: false,
      email,
      uid: decoded.uid,
      error: 'A verified Google email address is required for admin access.',
    };
  }

  const allowlist = await getAdminAllowlist();
  if (!allowlist.includes(email)) {
    return {
      ok: false,
      status: 403,
      isAdmin: false,
      email,
      uid: decoded.uid,
      error: `Account ${email} is not authorized as house admin.`,
    };
  }

  return {
    ok: true,
    isAdmin: true,
    email,
    uid: decoded.uid,
  };
}

/**
 * Express middleware requiring a verified Google Admin ID token on the allowlist.
 */
export async function requireAdmin(req, res, next) {
  try {
    const result = await verifyBearerAdminToken(req);
    if (!result.ok) {
      return res.status(result.status).json({
        isAdmin: false,
        ...(result.email ? { email: result.email } : {}),
        ...(result.uid ? { uid: result.uid } : {}),
        error: result.error,
      });
    }
    req.admin = { email: result.email, uid: result.uid };
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Validates a personal tenant link token (`tenant_tokens/{token}`) with `active === true`.
 */
export async function verifyTenantToken(rawToken) {
  if (typeof rawToken !== 'string') return null;
  const token = rawToken.trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(token)) {
    return null;
  }

  const tokenSnap = await db.collection(COLLECTIONS.TENANT_TOKENS).doc(token).get();
  if (!tokenSnap.exists) return null;

  const tokenData = tokenSnap.data();
  if (!tokenData || tokenData.active !== true || typeof tokenData.tenantId !== 'string') {
    return null;
  }

  const tenantSnap = await db.collection(COLLECTIONS.TENANTS).doc(tokenData.tenantId).get();
  if (!tenantSnap.exists) return null;

  const tenant = toPublicTenant(tenantSnap.id, tenantSnap.data());
  if (tenant.status !== 'active') return null;

  return {
    token,
    tokenData,
    tenant,
  };
}
