import crypto from 'node:crypto';
import express from 'express';
import {
  ensureBootstrapped,
  mergeFullHouseSettings,
  resolveActiveCycleId,
  toPublicHouseSettings,
} from '../bootstrap.js';
import {
  computeCycleOverview,
  computeDepositRedistribution,
  computeMoveOutSettlement,
  computeRolloverCandidates,
  computeTenantStatement,
  formatCompactRm,
  formatRm,
} from '../domain.js';
import {
  COLLECTIONS,
  db,
  mergePaymentSubmission,
  requireAdmin,
  stripUndefined,
  toPublicTenant,
} from '../firebaseAdmin.js';
import {
  buildPublicOcrSummaryBadge,
  detectServerDuplicate,
  sanitizePrivateOcrResult,
} from '../ocrSanitize.js';
import {
  getPublicPushConfig,
  removePushSubscription,
  savePushSubscription,
  sendTestPushNotification,
  setPushEnabled,
} from '../notifications.js';
import {
  generateQuickUploadKey,
  getQuickUploadConfig,
  setQuickUploadEnabled,
} from '../quickUpload.js';
import {
  ALLOWED_QR_MIMES,
  ALLOWED_RECEIPT_MIMES,
  deleteBinaryFileIfExists,
  saveBinaryFile,
  StorageValidationError,
} from '../storage.js';

const router = express.Router();

router.use(requireAdmin);

const PUBLIC_ADMIN_ACTOR = 'House Admin';

const VALID_ROUNDING_MODES = new Set(['smart', 'exact', 'round_up_10']);
const VALID_BILL_TYPES = new Set(['rent', 'fixed_shared', 'variable_shared', 'misc']);
const VALID_MISC_SPLIT_MODES = new Set(['equal', 'individual', 'reimbursement']);
const VALID_DEPOSIT_TYPES = new Set(['MOVE_IN', 'TOP_UP', 'DEDUCTION', 'REFUND', 'ADJUSTMENT']);
const VALID_REJECTION_REASONS = new Set([
  'WRONG_PAYEE',
  'WRONG_AMOUNT',
  'UNREADABLE',
  'DUPLICATE',
  'NOT_RECEIVED',
  'FAILED_TXN',
  'OTHER',
]);

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function generateTenantToken() {
  // 18 random bytes -> exact 24-character base64url token (144 bits entropy)
  return crypto.randomBytes(18).toString('base64url');
}

function assertNonEmptyString(value, fieldName, maxLength = 120) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, `${fieldName} is required.`);
  }
  return value.trim().slice(0, maxLength);
}

function parseIntSen(value, fieldName, { allowNegative = true, allowZero = true } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new HttpError(400, `${fieldName} must be a valid integer sen amount.`);
  }
  const intVal = Math.round(value);
  if (!allowNegative && intVal < 0) {
    throw new HttpError(400, `${fieldName} cannot be negative.`);
  }
  if (!allowZero && intVal === 0) {
    throw new HttpError(400, `${fieldName} must be non-zero.`);
  }
  return Object.is(intVal, -0) ? 0 : intVal;
}

function parseSortOrder(value) {
  const num = typeof value === 'number' ? value : Number(value);
  if (typeof value === 'boolean' || value === null || value === '' || !Number.isFinite(num)) {
    throw new HttpError(400, 'sortOrder must be a finite number.');
  }
  return Math.round(num);
}

function sanitizeStringArray(arr, maxItems = 30, maxLen = 80) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, maxLen);
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

function sanitizeManualOverrides(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = {};
  let count = 0;
  for (const [key, val] of Object.entries(raw)) {
    if (count >= 50) break;
    const trimmedKey = String(key).trim().slice(0, 64);
    if (trimmedKey && typeof val === 'number' && Number.isFinite(val)) {
      out[trimmedKey] = Math.round(val);
      count += 1;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

async function getActiveTokenRecordForTenant(tenantId) {
  const snap = await db
    .collection(COLLECTIONS.TENANT_TOKENS)
    .where('tenantId', '==', tenantId)
    .get();

  const activeDoc = snap.docs.find((d) => d.data()?.active === true);
  if (activeDoc) {
    return { token: activeDoc.id, data: activeDoc.data() };
  }
  return null;
}

async function buildAdminTenantWithToken(tenantId, tenantData) {
  const pub = toPublicTenant(tenantId, tenantData);
  const tokenRec = await getActiveTokenRecordForTenant(tenantId);
  return {
    ...pub,
    accessToken: tokenRec ? tokenRec.token : '',
    ...(tokenRec?.data?.notes ? { notes: String(tokenRec.data.notes) } : {}),
  };
}

/**
 * Shared atomic rollover helper used by both `POST /api/admin/cycles` and `POST /api/admin/cycles/rollover`.
 */
async function executeRollover({
  sourceCycleId,
  targetCycleId,
  tenantIds,
  lockSourceStatements = true,
  adminEmail,
}) {
  if (!/^\d{4}-\d{2}$/.test(sourceCycleId) || !/^\d{4}-\d{2}$/.test(targetCycleId)) {
    throw new HttpError(400, 'Valid sourceCycleId and targetCycleId (YYYY-MM) are required.');
  }
  if (sourceCycleId === targetCycleId) {
    throw new HttpError(400, 'Source and target billing cycles must be different.');
  }

  const selectedSet = new Set(sanitizeStringArray(tenantIds, 50, 64));
  if (selectedSet.size === 0) {
    return { createdBillIds: [] };
  }

  const [sourceCycleSnap, targetCycleSnap, tenantsSnap, billsSnap, ledgerSnap, subsSnap] =
    await Promise.all([
      db.collection(COLLECTIONS.CYCLES).doc(sourceCycleId).get(),
      db.collection(COLLECTIONS.CYCLES).doc(targetCycleId).get(),
      db.collection(COLLECTIONS.TENANTS).get(),
      db.collection(COLLECTIONS.BILL_ITEMS).where('cycleId', '==', sourceCycleId).get(),
      db.collection(COLLECTIONS.LEDGER_TRANSACTIONS).where('cycleId', '==', sourceCycleId).get(),
      db.collection(COLLECTIONS.PAYMENT_SUBMISSIONS).where('cycleId', '==', sourceCycleId).get(),
    ]);

  if (!sourceCycleSnap.exists) {
    throw new HttpError(404, `Source cycle ${sourceCycleId} not found.`);
  }
  if (!targetCycleSnap.exists) {
    throw new HttpError(404, `Target cycle ${targetCycleId} not found.`);
  }

  const sourceCycle = sourceCycleSnap.data();
  const tenants = tenantsSnap.docs.map((d) => toPublicTenant(d.id, d.data()));
  const sourceBills = billsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const sourceTxs = ledgerSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const sourceSubs = subsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

  // Prevent double-rolling any tenant already settled via CARRYOVER_SETTLED in sourceCycleId
  const alreadyCarriedIds = new Set(
    sourceTxs.filter((tx) => tx.type === 'CARRYOVER_SETTLED').map((tx) => tx.tenantId),
  );

  const overview = computeCycleOverview({
    cycleId: sourceCycleId,
    tenants,
    billItems: sourceBills,
    ledgerTransactions: sourceTxs,
    submissions: sourceSubs,
    roundingMode: sourceCycle.roundingMode || 'smart',
    carriedForwardTenantIds: alreadyCarriedIds,
  });

  const candidates = computeRolloverCandidates(overview.statements, sourceCycleId).filter((c) =>
    selectedSet.has(c.tenantId),
  );

  if (candidates.length === 0) {
    return { createdBillIds: [] };
  }

  const now = new Date().toISOString();
  const batch = db.batch();
  const createdBillIds = [];

  candidates.forEach((candidate, index) => {
    const billRef = db.collection(COLLECTIONS.BILL_ITEMS).doc();
    createdBillIds.push(billRef.id);

    batch.set(billRef, {
      id: billRef.id,
      cycleId: targetCycleId,
      type: 'misc',
      splitMode: 'individual',
      label: candidate.suggestedLabel,
      totalAmountSen: candidate.balanceSen,
      participantIds: [],
      tenantId: candidate.tenantId,
      paidByTenantId: null,
      templateId: null,
      sourceCycleId,
      isCarryOver: true,
      creditsDeposit: false,
      billProofFileId: null,
      billProofName: null,
      billProofMimeType: null,
      notes: '',
      sortOrder: index + 1,
      createdAt: now,
      updatedAt: now,
    });

    if (lockSourceStatements !== false) {
      const txRef = db.collection(COLLECTIONS.LEDGER_TRANSACTIONS).doc();
      batch.set(txRef, {
        id: txRef.id,
        cycleId: sourceCycleId,
        tenantId: candidate.tenantId,
        type: 'CARRYOVER_SETTLED',
        amountSen: candidate.balanceSen,
        submissionId: null,
        relatedTransactionId: null,
        note: `Carried forward to ${targetCycleId}`,
        createdBy: PUBLIC_ADMIN_ACTOR,
        createdAt: now,
      });
    }
  });

  batch.update(db.collection(COLLECTIONS.CYCLES).doc(targetCycleId), {
    rolloverAppliedFromCycleId: sourceCycleId,
    updatedAt: now,
  });

  await batch.commit();
  return { createdBillIds };
}

// ============================================================================
// GET /api/admin/me
// ============================================================================

router.get('/me', (req, res) => {
  return res.json({
    isAdmin: true,
    email: req.admin.email,
    uid: req.admin.uid,
  });
});

// ============================================================================
// Settings & DuitNow QR (public `settings/house` + server-only `settings/payment_instructions`)
// ============================================================================

const PAYMENT_INSTRUCTIONS_ID = 'payment_instructions';

async function loadSettingsPair() {
  await ensureBootstrapped();
  const houseRef = db.collection(COLLECTIONS.SETTINGS).doc('house');
  const payRef = db.collection(COLLECTIONS.SETTINGS).doc(PAYMENT_INSTRUCTIONS_ID);
  const [houseSnap, paySnap] = await Promise.all([houseRef.get(), payRef.get()]);
  return {
    houseRef,
    payRef,
    house: houseSnap.data() || {},
    pay: paySnap.data() || {},
  };
}

/** Writes both settings docs from merged state and returns the merged HouseSettings. */
async function saveSettingsPair({ houseRef, payRef, house, pay }, housePatch, payPatch) {
  const now = new Date().toISOString();
  const nextPay = { ...pay, ...payPatch, updatedAt: now };
  const nextHouse = toPublicHouseSettings({ ...house, ...housePatch, updatedAt: now }, nextPay);
  await Promise.all([houseRef.set(nextHouse), payRef.set(stripUndefined(nextPay))]);
  return mergeFullHouseSettings(nextHouse, nextPay);
}

router.get('/settings', async (_req, res, next) => {
  try {
    const { house, pay } = await loadSettingsPair();
    return res.json(mergeFullHouseSettings(house, pay));
  } catch (err) {
    return next(err);
  }
});

router.patch('/settings', async (req, res, next) => {
  try {
    const pair = await loadSettingsPair();
    const body = req.body || {};

    const housePatch = {};
    const payPatch = {};

    if (body.houseName !== undefined) {
      housePatch.houseName = assertNonEmptyString(body.houseName, 'houseName', 100);
    }
    if (body.payeeName !== undefined) {
      payPatch.payeeName = assertNonEmptyString(body.payeeName, 'payeeName', 120);
    }
    if (body.payeeAliases !== undefined) {
      payPatch.payeeAliases = sanitizeStringArray(body.payeeAliases, 20, 120);
    }
    if (body.bankName !== undefined) {
      const bank = String(body.bankName ?? '').trim().slice(0, 60);
      payPatch.bankName = bank;
      housePatch.bankName = bank;
    }
    if (body.bankAccountNumber !== undefined) {
      payPatch.bankAccountNumber = String(body.bankAccountNumber ?? '').trim().slice(0, 40);
    }
    if (body.bankAccountLast4 !== undefined) {
      const cleaned = String(body.bankAccountLast4 ?? '').replace(/\D/g, '').slice(-4);
      payPatch.bankAccountLast4 = cleaned;
      housePatch.bankAccountLast4 = cleaned;
    }
    if (body.duitNowId !== undefined) {
      payPatch.duitNowId = String(body.duitNowId ?? '').trim().slice(0, 60);
    }
    if (body.defaultRoundingMode !== undefined) {
      if (!VALID_ROUNDING_MODES.has(body.defaultRoundingMode)) {
        throw new HttpError(400, 'Invalid defaultRoundingMode.');
      }
      housePatch.defaultRoundingMode = body.defaultRoundingMode;
    }
    if (body.dueDayOfMonth !== undefined) {
      const day = Math.round(Number(body.dueDayOfMonth));
      if (!Number.isFinite(day) || day < 1 || day > 31) {
        throw new HttpError(400, 'dueDayOfMonth must be between 1 and 31.');
      }
      housePatch.dueDayOfMonth = day;
    }
    if (body.moveInFeeTemplate !== undefined) {
      if (!Array.isArray(body.moveInFeeTemplate)) {
        throw new HttpError(400, 'moveInFeeTemplate must be an array.');
      }
      housePatch.moveInFeeTemplate = body.moveInFeeTemplate.slice(0, 20).map((item, idx) => ({
        id:
          typeof item?.id === 'string' && item.id.trim()
            ? item.id.trim().slice(0, 64)
            : `fee-${idx + 1}`,
        label: assertNonEmptyString(item?.label, `moveInFeeTemplate[${idx}].label`, 80),
        amountSen: parseIntSen(item?.amountSen, `moveInFeeTemplate[${idx}].amountSen`, {
          allowNegative: false,
        }),
        creditsDeposit: Boolean(item?.creditsDeposit),
        enabled: item?.enabled !== false,
      }));
    }

    const merged = await saveSettingsPair(pair, housePatch, payPatch);
    return res.json(merged);
  } catch (err) {
    return next(err);
  }
});

router.post('/settings/duitnow-qr', async (req, res, next) => {
  let newFileId = null;
  try {
    const { fileName, mimeType, fileBase64 } = req.body || {};
    if (typeof fileName !== 'string' || typeof mimeType !== 'string' || typeof fileBase64 !== 'string') {
      throw new HttpError(400, 'fileName, mimeType, and fileBase64 are required.');
    }

    const pair = await loadSettingsPair();
    const previousQrFileId = pair.pay.duitNowQrFileId || null;

    const saved = await saveBinaryFile({
      kind: 'duitnow_qr',
      fileName,
      mimeType,
      fileBase64,
      allowedMimes: ALLOWED_QR_MIMES,
    });
    newFileId = saved.id;

    const merged = await saveSettingsPair(
      pair,
      { hasDuitNowQr: true },
      { duitNowQrFileId: saved.id, duitNowQrMimeType: saved.mimeType },
    );
    newFileId = null;

    if (previousQrFileId && previousQrFileId !== saved.id) {
      await deleteBinaryFileIfExists(previousQrFileId);
    }

    return res.json(merged);
  } catch (err) {
    if (newFileId) {
      await deleteBinaryFileIfExists(newFileId);
    }
    return next(err);
  }
});

router.delete('/settings/duitnow-qr', async (_req, res, next) => {
  try {
    const pair = await loadSettingsPair();

    if (pair.pay.duitNowQrFileId) {
      await deleteBinaryFileIfExists(pair.pay.duitNowQrFileId);
    }

    const merged = await saveSettingsPair(
      pair,
      { hasDuitNowQr: false },
      { duitNowQrFileId: null, duitNowQrMimeType: null },
    );
    return res.json(merged);
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// Tenants, Tokens & Move-Out Settlement
// ============================================================================

router.get('/tenants', async (_req, res, next) => {
  try {
    const [tenantsSnap, tokensSnap] = await Promise.all([
      db.collection(COLLECTIONS.TENANTS).get(),
      db.collection(COLLECTIONS.TENANT_TOKENS).where('active', '==', true).get(),
    ]);

    const tokenByTenantId = new Map();
    for (const d of tokensSnap.docs) {
      const data = d.data();
      if (data?.tenantId && !tokenByTenantId.has(data.tenantId)) {
        tokenByTenantId.set(data.tenantId, { token: d.id, notes: data.notes });
      }
    }

    const result = tenantsSnap.docs
      .map((d) => {
        const pub = toPublicTenant(d.id, d.data());
        const tok = tokenByTenantId.get(d.id);
        return {
          ...pub,
          accessToken: tok ? tok.token : '',
          ...(tok?.notes ? { notes: String(tok.notes) } : {}),
        };
      })
      .sort((a, b) => {
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        return a.name.localeCompare(b.name);
      });

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/tenants', async (req, res, next) => {
  try {
    const { house } = await ensureBootstrapped();
    const body = req.body || {};

    const name = assertNonEmptyString(body.name, 'name', 80);
    const roomLabel =
      typeof body.roomLabel === 'string' && body.roomLabel.trim()
        ? body.roomLabel.trim().slice(0, 40)
        : undefined;
    const baseRentSen = parseIntSen(body.baseRentSen ?? 0, 'baseRentSen', {
      allowNegative: false,
    });
    const isHouseLead = Boolean(body.isHouseLead);
    const includeInDefaultSplits = body.includeInDefaultSplits !== false;
    const initialDepositSen =
      body.initialDepositSen !== undefined && body.initialDepositSen !== null
        ? parseIntSen(body.initialDepositSen, 'initialDepositSen', { allowNegative: false })
        : 0;
    const moveInDate =
      typeof body.moveInDate === 'string' && body.moveInDate.trim()
        ? body.moveInDate.trim().slice(0, 20)
        : null;
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';

    const [existingTenantsSnap, cyclesSnap] = await Promise.all([
      db.collection(COLLECTIONS.TENANTS).get(),
      db.collection(COLLECTIONS.CYCLES).get(),
    ]);

    const maxSort = existingTenantsSnap.docs.reduce(
      (max, d) => Math.max(max, Number(d.data()?.sortOrder ?? 0)),
      0,
    );
    const sortOrder =
      typeof body.sortOrder === 'number' && Number.isFinite(body.sortOrder)
        ? Math.round(body.sortOrder)
        : maxSort + 1;

    const now = new Date().toISOString();
    const tenantRef = db.collection(COLLECTIONS.TENANTS).doc();
    const accessToken = generateTenantToken();

    const tenantDoc = stripUndefined({
      id: tenantRef.id,
      name,
      ...(roomLabel ? { roomLabel } : {}),
      baseRentSen,
      isHouseLead,
      includeInDefaultSplits,
      status: 'active',
      depositBalanceSen: initialDepositSen,
      moveInDate,
      moveOutDate: null,
      sortOrder,
      createdAt: now,
      updatedAt: now,
    });

    const batch = db.batch();
    batch.set(tenantRef, tenantDoc);

    const tokenRef = db.collection(COLLECTIONS.TENANT_TOKENS).doc(accessToken);
    batch.set(
      tokenRef,
      stripUndefined({
        tenantId: tenantRef.id,
        active: true,
        ...(notes ? { notes } : {}),
        createdAt: now,
      }),
    );

    if (initialDepositSen > 0) {
      const depTxRef = db.collection(COLLECTIONS.DEPOSIT_TRANSACTIONS).doc();
      batch.set(depTxRef, {
        id: depTxRef.id,
        tenantId: tenantRef.id,
        type: 'MOVE_IN',
        amountSen: initialDepositSen,
        label: 'Initial deposit held',
        cycleId: typeof body.cycleId === 'string' ? body.cycleId : null,
        submissionId: null,
        note: '',
        createdBy: PUBLIC_ADMIN_ACTOR,
        createdAt: now,
      });
    }

    const cycles = cyclesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const targetCycleId =
      typeof body.cycleId === 'string' && cycles.some((c) => c.id === body.cycleId)
        ? body.cycleId
        : resolveActiveCycleId(cycles);
    const targetCycle = cycles.find((c) => c.id === targetCycleId);

    const shouldAddRent = body.addRentToOpenCycle !== false;

    if (shouldAddRent && baseRentSen > 0 && targetCycle && targetCycle.status === 'open') {
      const rentRef = db.collection(COLLECTIONS.BILL_ITEMS).doc();
      batch.set(rentRef, {
        id: rentRef.id,
        cycleId: targetCycle.id,
        type: 'rent',
        label: 'Rent',
        totalAmountSen: baseRentSen,
        participantIds: [],
        tenantId: tenantRef.id,
        paidByTenantId: null,
        templateId: null,
        sourceCycleId: null,
        isCarryOver: false,
        creditsDeposit: false,
        billProofFileId: null,
        billProofName: null,
        billProofMimeType: null,
        notes: '',
        sortOrder: 10 + sortOrder,
        createdAt: now,
        updatedAt: now,
      });
    }

    if (body.applyMoveInPackage === true && targetCycle) {
      const sourceItems =
        Array.isArray(body.moveInItems) && body.moveInItems.length > 0
          ? body.moveInItems
          : (house?.moveInFeeTemplate || []).filter((item) => item.enabled !== false);

      sourceItems.forEach((item, idx) => {
        const amt = parseIntSen(item.amountSen, `moveInItems[${idx}].amountSen`, {
          allowNegative: false,
        });
        if (amt === 0) return;
        const itemRef = db.collection(COLLECTIONS.BILL_ITEMS).doc();
        batch.set(itemRef, {
          id: itemRef.id,
          cycleId: targetCycle.id,
          type: 'misc',
          splitMode: 'individual',
          label: assertNonEmptyString(item.label, `moveInItems[${idx}].label`, 80),
          totalAmountSen: amt,
          participantIds: [],
          tenantId: tenantRef.id,
          paidByTenantId: null,
          templateId: null,
          sourceCycleId: null,
          isCarryOver: false,
          creditsDeposit: Boolean(item.creditsDeposit),
          billProofFileId: null,
          billProofName: null,
          billProofMimeType: null,
          notes: '',
          sortOrder: 200 + idx,
          createdAt: now,
          updatedAt: now,
        });
      });
    }

    await batch.commit();

    return res.status(201).json({
      ...toPublicTenant(tenantRef.id, tenantDoc),
      accessToken,
      ...(notes ? { notes } : {}),
    });
  } catch (err) {
    return next(err);
  }
});

router.patch('/tenants/:id', async (req, res, next) => {
  try {
    const tenantId = req.params.id;
    const tenantRef = db.collection(COLLECTIONS.TENANTS).doc(tenantId);
    const snap = await tenantRef.get();
    if (!snap.exists) {
      throw new HttpError(404, 'Tenant not found.');
    }

    const current = snap.data();
    const body = req.body || {};
    const patch = {};

    if (body.name !== undefined) {
      patch.name = assertNonEmptyString(body.name, 'name', 80);
    }
    if (body.roomLabel !== undefined) {
      patch.roomLabel = String(body.roomLabel ?? '').trim().slice(0, 40);
    }
    if (body.baseRentSen !== undefined) {
      patch.baseRentSen = parseIntSen(body.baseRentSen, 'baseRentSen', { allowNegative: false });
    }
    if (body.isHouseLead !== undefined) {
      patch.isHouseLead = Boolean(body.isHouseLead);
    }
    if (body.includeInDefaultSplits !== undefined) {
      patch.includeInDefaultSplits = Boolean(body.includeInDefaultSplits);
    }
    if (body.status !== undefined) {
      if (body.status !== 'active' && body.status !== 'moved_out') {
        throw new HttpError(400, 'status must be active or moved_out.');
      }
      patch.status = body.status;
    }
    if (body.moveInDate !== undefined) {
      patch.moveInDate = body.moveInDate ? String(body.moveInDate).trim().slice(0, 20) : null;
    }
    if (body.moveOutDate !== undefined) {
      patch.moveOutDate = body.moveOutDate ? String(body.moveOutDate).trim().slice(0, 20) : null;
    }
    if (body.sortOrder !== undefined) {
      patch.sortOrder = parseSortOrder(body.sortOrder);
    }

    const now = new Date().toISOString();
    const updatedTenant = {
      ...current,
      ...patch,
      updatedAt: now,
    };

    const batch = db.batch();
    batch.set(tenantRef, stripUndefined(updatedTenant), { merge: true });

    // Revoke all active portal tokens when a tenant is marked moved_out
    if (patch.status === 'moved_out') {
      const tokensSnap = await db
        .collection(COLLECTIONS.TENANT_TOKENS)
        .where('tenantId', '==', tenantId)
        .get();
      for (const tokenDoc of tokensSnap.docs) {
        if (tokenDoc.data()?.active === true) {
          batch.update(tokenDoc.ref, {
            active: false,
            rotatedAt: now,
            ...(body.notes !== undefined
              ? { notes: String(body.notes ?? '').trim().slice(0, 500) }
              : {}),
          });
        }
      }
    } else if (body.notes !== undefined) {
      // Store optional private admin notes on active token doc (keeps public `tenants` ZERO PII)
      const tokenRec = await getActiveTokenRecordForTenant(tenantId);
      if (tokenRec) {
        batch.update(db.collection(COLLECTIONS.TENANT_TOKENS).doc(tokenRec.token), {
          notes: String(body.notes ?? '').trim().slice(0, 500),
        });
      }
    }

    // Sync rent bill items in all open cycles if requested
    if (body.syncOpenCycleRent === true && patch.baseRentSen !== undefined) {
      const openCyclesSnap = await db
        .collection(COLLECTIONS.CYCLES)
        .where('status', '==', 'open')
        .get();

      for (const cycleDoc of openCyclesSnap.docs) {
        const rentItemsSnap = await db
          .collection(COLLECTIONS.BILL_ITEMS)
          .where('cycleId', '==', cycleDoc.id)
          .get();

        let matchedExisting = false;
        for (const itemDoc of rentItemsSnap.docs) {
          const item = itemDoc.data();
          if (item.type !== 'rent') continue;

          if (item.tenantId === tenantId) {
            matchedExisting = true;
            batch.update(itemDoc.ref, {
              totalAmountSen: patch.baseRentSen,
              updatedAt: now,
            });
          } else if (
            !item.tenantId &&
            item.manualOverrides &&
            Object.prototype.hasOwnProperty.call(item.manualOverrides, tenantId)
          ) {
            matchedExisting = true;
            batch.update(itemDoc.ref, {
              manualOverrides: {
                ...item.manualOverrides,
                [tenantId]: patch.baseRentSen,
              },
              updatedAt: now,
            });
          }
        }

        if (!matchedExisting && updatedTenant.status === 'active' && patch.baseRentSen > 0) {
          const newRentRef = db.collection(COLLECTIONS.BILL_ITEMS).doc();
          batch.set(newRentRef, {
            id: newRentRef.id,
            cycleId: cycleDoc.id,
            type: 'rent',
            label: 'Rent',
            totalAmountSen: patch.baseRentSen,
            participantIds: [],
            tenantId,
            paidByTenantId: null,
            templateId: null,
            sourceCycleId: null,
            isCarryOver: false,
            creditsDeposit: false,
            billProofFileId: null,
            billProofName: null,
            billProofMimeType: null,
            notes: '',
            sortOrder: 10 + (updatedTenant.sortOrder ?? 0),
            createdAt: now,
            updatedAt: now,
          });
        }
      }
    }

    await batch.commit();
    const result = await buildAdminTenantWithToken(tenantId, updatedTenant);
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/tenants/:id/rotate-token', async (req, res, next) => {
  try {
    const tenantId = req.params.id;
    const tenantRef = db.collection(COLLECTIONS.TENANTS).doc(tenantId);
    const tenantSnap = await tenantRef.get();
    if (!tenantSnap.exists) {
      throw new HttpError(404, 'Tenant not found.');
    }

    const newToken = generateTenantToken();
    const now = new Date().toISOString();

    await db.runTransaction(async (tx) => {
      const existingQuery = db
        .collection(COLLECTIONS.TENANT_TOKENS)
        .where('tenantId', '==', tenantId);
      const existingSnap = await tx.get(existingQuery);

      let preservedNotes = '';
      for (const docSnap of existingSnap.docs) {
        const data = docSnap.data();
        if (data?.active === true) {
          if (!preservedNotes && typeof data.notes === 'string') {
            preservedNotes = data.notes;
          }
          tx.update(docSnap.ref, {
            active: false,
            rotatedAt: now,
          });
        }
      }

      const newTokenRef = db.collection(COLLECTIONS.TENANT_TOKENS).doc(newToken);
      tx.set(
        newTokenRef,
        stripUndefined({
          tenantId,
          active: true,
          ...(preservedNotes ? { notes: preservedNotes } : {}),
          createdAt: now,
        }),
      );
    });

    return res.json({ tenantId, accessToken: newToken });
  } catch (err) {
    return next(err);
  }
});

router.post('/tenants/:id/move-out', async (req, res, next) => {
  try {
    const tenantId = req.params.id;
    const body = req.body || {};
    const cycleId = typeof body.cycleId === 'string' ? body.cycleId.trim() : '';
    if (!/^\d{4}-\d{2}$/.test(cycleId)) {
      throw new HttpError(400, 'Valid cycleId (YYYY-MM) is required for move-out settlement.');
    }

    const rawDeductions = Array.isArray(body.deductions) ? body.deductions : [];
    const deductions = rawDeductions.slice(0, 30).map((d, idx) => ({
      id: typeof d?.id === 'string' && d.id.trim() ? d.id.trim().slice(0, 64) : `ded-${idx + 1}`,
      label: assertNonEmptyString(d?.label, `deductions[${idx}].label`, 100),
      amountSen: parseIntSen(d?.amountSen ?? 0, `deductions[${idx}].amountSen`, {
        allowNegative: false,
      }),
    }));

    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
    const moveOutDate =
      typeof body.moveOutDate === 'string' && body.moveOutDate.trim()
        ? body.moveOutDate.trim().slice(0, 20)
        : new Date().toISOString().slice(0, 10);

    const settlement = await db.runTransaction(async (tx) => {
      const tenantRef = db.collection(COLLECTIONS.TENANTS).doc(tenantId);
      const cycleRef = db.collection(COLLECTIONS.CYCLES).doc(cycleId);
      const billsQuery = db.collection(COLLECTIONS.BILL_ITEMS).where('cycleId', '==', cycleId);
      const ledgerQuery = db
        .collection(COLLECTIONS.LEDGER_TRANSACTIONS)
        .where('cycleId', '==', cycleId);
      const subsQuery = db
        .collection(COLLECTIONS.PAYMENT_SUBMISSIONS)
        .where('cycleId', '==', cycleId);
      const tokensQuery = db
        .collection(COLLECTIONS.TENANT_TOKENS)
        .where('tenantId', '==', tenantId);

      const [tenantSnap, cycleSnap, billsSnap, ledgerSnap, subsSnap, tokensSnap] =
        await Promise.all([
          tx.get(tenantRef),
          tx.get(cycleRef),
          tx.get(billsQuery),
          tx.get(ledgerQuery),
          tx.get(subsQuery),
          tx.get(tokensQuery),
        ]);

      if (!tenantSnap.exists) {
        throw new HttpError(404, 'Tenant not found.');
      }
      if (!cycleSnap.exists) {
        throw new HttpError(404, `Billing cycle ${cycleId} not found.`);
      }

      const tenant = toPublicTenant(tenantSnap.id, tenantSnap.data());
      if (tenant.status === 'moved_out') {
        throw new HttpError(409, 'Tenant has already been settled and marked moved out.');
      }

      const cycle = cycleSnap.data();
      const cycleBills = billsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const cycleLedger = ledgerSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const cycleSubs = subsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

      const isCarriedForward = cycleLedger.some(
        (entry) => entry.tenantId === tenantId && entry.type === 'CARRYOVER_SETTLED',
      );

      const statement = computeTenantStatement({
        cycleId,
        tenant,
        billItems: cycleBills,
        ledgerTransactions: cycleLedger,
        submissions: cycleSubs,
        roundingMode: cycle.roundingMode || 'smart',
        isCarriedForward,
      });

      const computed = computeMoveOutSettlement({
        tenantId: tenant.id,
        tenantName: tenant.name,
        heldDepositSen: tenant.depositBalanceSen,
        unpaidBalanceSen: tenant.isHouseLead || statement.isCarriedForward ? 0 : statement.balanceSen,
        deductions,
      });

      const now = new Date().toISOString();
      let remainingDepositPool = Math.max(0, tenant.depositBalanceSen);

      // 1. Apply itemized move-out deductions from held deposit
      for (const ded of computed.deductions) {
        if (ded.amountSen <= 0 || remainingDepositPool <= 0) continue;
        const applied = Math.min(remainingDepositPool, ded.amountSen);
        remainingDepositPool -= applied;

        const depTxRef = db.collection(COLLECTIONS.DEPOSIT_TRANSACTIONS).doc();
        tx.set(depTxRef, {
          id: depTxRef.id,
          tenantId: tenant.id,
          type: 'DEDUCTION',
          amountSen: -applied,
          label: ded.label,
          cycleId,
          submissionId: null,
          note: note || 'Move-out deduction',
          createdBy: PUBLIC_ADMIN_ACTOR,
          createdAt: now,
        });
      }

      // 2. Apply unpaid balance offset from remaining deposit and settle cycle ledger accordingly
      if (computed.unpaidBalanceSen > 0 && remainingDepositPool > 0) {
        const appliedBill = Math.min(remainingDepositPool, computed.unpaidBalanceSen);
        remainingDepositPool -= appliedBill;

        const depTxRef = db.collection(COLLECTIONS.DEPOSIT_TRANSACTIONS).doc();
        tx.set(depTxRef, {
          id: depTxRef.id,
          tenantId: tenant.id,
          type: 'DEDUCTION',
          amountSen: -appliedBill,
          label: `Final unpaid balance offset (${cycleId})`,
          cycleId,
          submissionId: null,
          note: note || 'Offset unpaid rent/bills on move-out',
          createdBy: PUBLIC_ADMIN_ACTOR,
          createdAt: now,
        });

        const ledgerTxRef = db.collection(COLLECTIONS.LEDGER_TRANSACTIONS).doc();
        tx.set(ledgerTxRef, {
          id: ledgerTxRef.id,
          cycleId,
          tenantId: tenant.id,
          type: 'MANUAL_PAYMENT',
          amountSen: appliedBill,
          submissionId: null,
          relatedTransactionId: null,
          note: note || 'Settled from security deposit on move-out',
          createdBy: PUBLIC_ADMIN_ACTOR,
          createdAt: now,
        });
      }

      // 3. Refund any remaining held deposit back to tenant
      if (remainingDepositPool > 0) {
        const refundTxRef = db.collection(COLLECTIONS.DEPOSIT_TRANSACTIONS).doc();
        tx.set(refundTxRef, {
          id: refundTxRef.id,
          tenantId: tenant.id,
          type: 'REFUND',
          amountSen: -remainingDepositPool,
          label: 'Move-out deposit refund',
          cycleId,
          submissionId: null,
          note: note || computed.summaryText.slice(0, 480),
          createdBy: PUBLIC_ADMIN_ACTOR,
          createdAt: now,
        });
        remainingDepositPool = 0;
      }

      // 4. Mark tenant moved_out with depositBalanceSen = 0 and revoke all active portal tokens
      tx.update(tenantRef, {
        depositBalanceSen: 0,
        status: 'moved_out',
        moveOutDate,
        updatedAt: now,
      });

      for (const tokenDoc of tokensSnap.docs) {
        if (tokenDoc.data()?.active === true) {
          tx.update(tokenDoc.ref, {
            active: false,
            rotatedAt: now,
          });
        }
      }

      return computed;
    });

    return res.json(settlement);
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// Fixed Recurring Shared Bills CRUD
// ============================================================================

router.post('/fixed-bills', async (req, res, next) => {
  try {
    const body = req.body || {};
    const label = assertNonEmptyString(body.label, 'label', 100);
    const amountSen = parseIntSen(body.amountSen, 'amountSen', { allowNegative: false });
    const participantIds = sanitizeStringArray(body.participantIds, 30, 64);
    const roundingMode =
      body.roundingMode !== undefined && VALID_ROUNDING_MODES.has(body.roundingMode)
        ? body.roundingMode
        : undefined;
    const manualOverrides = sanitizeManualOverrides(body.manualOverrides);
    const active = body.active !== false;

    const existingSnap = await db.collection(COLLECTIONS.FIXED_BILLS).get();
    const maxSort = existingSnap.docs.reduce(
      (max, d) => Math.max(max, Number(d.data()?.sortOrder ?? 0)),
      0,
    );
    const sortOrder =
      typeof body.sortOrder === 'number' && Number.isFinite(body.sortOrder)
        ? Math.round(body.sortOrder)
        : maxSort + 1;

    const now = new Date().toISOString();
    const ref = db.collection(COLLECTIONS.FIXED_BILLS).doc();
    const item = stripUndefined({
      id: ref.id,
      label,
      amountSen,
      participantIds,
      ...(roundingMode ? { roundingMode } : {}),
      ...(manualOverrides ? { manualOverrides } : {}),
      active,
      sortOrder,
      createdAt: now,
      updatedAt: now,
    });

    await ref.set(item);
    return res.status(201).json(item);
  } catch (err) {
    return next(err);
  }
});

router.patch('/fixed-bills/:id', async (req, res, next) => {
  try {
    const ref = db.collection(COLLECTIONS.FIXED_BILLS).doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists) {
      throw new HttpError(404, 'Fixed bill template not found.');
    }

    const current = snap.data();
    const body = req.body || {};
    const patch = {};

    if (body.label !== undefined) {
      patch.label = assertNonEmptyString(body.label, 'label', 100);
    }
    if (body.amountSen !== undefined) {
      patch.amountSen = parseIntSen(body.amountSen, 'amountSen', { allowNegative: false });
    }
    if (body.participantIds !== undefined) {
      patch.participantIds = sanitizeStringArray(body.participantIds, 30, 64);
    }
    if (body.roundingMode !== undefined) {
      if (body.roundingMode === null) {
        patch.roundingMode = undefined;
      } else if (VALID_ROUNDING_MODES.has(body.roundingMode)) {
        patch.roundingMode = body.roundingMode;
      } else {
        throw new HttpError(400, 'Invalid roundingMode.');
      }
    }
    if (body.manualOverrides !== undefined) {
      patch.manualOverrides = sanitizeManualOverrides(body.manualOverrides) || {};
    }
    if (body.active !== undefined) {
      patch.active = Boolean(body.active);
    }
    if (body.sortOrder !== undefined) {
      patch.sortOrder = parseSortOrder(body.sortOrder);
    }

    const updated = stripUndefined({
      ...current,
      ...patch,
      id: ref.id,
      updatedAt: new Date().toISOString(),
    });

    await ref.set(updated);
    return res.json(updated);
  } catch (err) {
    return next(err);
  }
});

router.delete('/fixed-bills/:id', async (req, res, next) => {
  try {
    const ref = db.collection(COLLECTIONS.FIXED_BILLS).doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists) {
      throw new HttpError(404, 'Fixed bill template not found.');
    }
    await ref.delete();
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// Billing Cycles, Rollover, Bill Items & Move-In Package
// ============================================================================

router.post('/cycles', async (req, res, next) => {
  try {
    const { house } = await ensureBootstrapped();
    const body = req.body || {};

    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!/^\d{4}-\d{2}$/.test(id)) {
      throw new HttpError(400, 'Cycle id must be in YYYY-MM format (e.g. 2027-01).');
    }

    const label = assertNonEmptyString(body.label, 'label', 60);
    const dueDate = assertNonEmptyString(body.dueDate, 'dueDate', 20);
    const roundingMode =
      body.roundingMode && VALID_ROUNDING_MODES.has(body.roundingMode)
        ? body.roundingMode
        : house?.defaultRoundingMode || 'smart';
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';

    const cycleRef = db.collection(COLLECTIONS.CYCLES).doc(id);
    const existing = await cycleRef.get();
    if (existing.exists) {
      throw new HttpError(409, `Billing cycle ${id} already exists.`);
    }

    const now = new Date().toISOString();
    const cycle = {
      id,
      label,
      dueDate,
      status: 'open',
      roundingMode,
      rolloverAppliedFromCycleId: null,
      notes,
      createdAt: now,
      updatedAt: now,
    };

    const batch = db.batch();
    batch.set(cycleRef, cycle);

    if (body.populateRent === true) {
      const tenantsSnap = await db.collection(COLLECTIONS.TENANTS).get();
      const activeTenants = tenantsSnap.docs
        .map((d) => toPublicTenant(d.id, d.data()))
        .filter((t) => t.status === 'active' && t.baseRentSen > 0)
        .sort((a, b) => a.sortOrder - b.sortOrder);

      activeTenants.forEach((t, idx) => {
        const rentRef = db.collection(COLLECTIONS.BILL_ITEMS).doc();
        batch.set(rentRef, {
          id: rentRef.id,
          cycleId: id,
          type: 'rent',
          label: 'Rent',
          totalAmountSen: t.baseRentSen,
          participantIds: [],
          tenantId: t.id,
          paidByTenantId: null,
          templateId: null,
          sourceCycleId: null,
          isCarryOver: false,
          creditsDeposit: false,
          billProofFileId: null,
          billProofName: null,
          billProofMimeType: null,
          notes: '',
          sortOrder: 10 + idx,
          createdAt: now,
          updatedAt: now,
        });
      });
    }

    if (body.populateFixedBills === true) {
      const fixedSnap = await db.collection(COLLECTIONS.FIXED_BILLS).get();
      const activeFixed = fixedSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((fb) => fb.active !== false)
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

      activeFixed.forEach((fb, idx) => {
        const billRef = db.collection(COLLECTIONS.BILL_ITEMS).doc();
        batch.set(
          billRef,
          stripUndefined({
            id: billRef.id,
            cycleId: id,
            type: 'fixed_shared',
            label: fb.label,
            totalAmountSen: fb.amountSen,
            participantIds: Array.isArray(fb.participantIds) ? fb.participantIds : [],
            tenantId: null,
            paidByTenantId: null,
            ...(fb.roundingMode ? { roundingMode: fb.roundingMode } : {}),
            ...(fb.manualOverrides ? { manualOverrides: fb.manualOverrides } : {}),
            templateId: fb.id,
            sourceCycleId: null,
            isCarryOver: false,
            creditsDeposit: false,
            billProofFileId: null,
            billProofName: null,
            billProofMimeType: null,
            notes: '',
            sortOrder: 50 + idx,
            createdAt: now,
            updatedAt: now,
          }),
        );
      });
    }

    await batch.commit();

    if (
      typeof body.rolloverFromCycleId === 'string' &&
      Array.isArray(body.rolloverTenantIds) &&
      body.rolloverTenantIds.length > 0
    ) {
      await executeRollover({
        sourceCycleId: body.rolloverFromCycleId.trim(),
        targetCycleId: id,
        tenantIds: body.rolloverTenantIds,
        lockSourceStatements: body.lockSourceStatements !== false,
        adminEmail: req.admin.email,
      });
    }

    const savedSnap = await cycleRef.get();
    return res.status(201).json({ id: savedSnap.id, ...savedSnap.data() });
  } catch (err) {
    return next(err);
  }
});

router.post('/cycles/rollover', async (req, res, next) => {
  try {
    const body = req.body || {};
    const result = await executeRollover({
      sourceCycleId: typeof body.sourceCycleId === 'string' ? body.sourceCycleId.trim() : '',
      targetCycleId: typeof body.targetCycleId === 'string' ? body.targetCycleId.trim() : '',
      tenantIds: body.tenantIds,
      lockSourceStatements: body.lockSourceStatements !== false,
      adminEmail: req.admin.email,
    });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.post('/cycles/move-in-package', async (req, res, next) => {
  try {
    const body = req.body || {};
    const cycleId = typeof body.cycleId === 'string' ? body.cycleId.trim() : '';
    const tenantId = typeof body.tenantId === 'string' ? body.tenantId.trim() : '';

    if (!/^\d{4}-\d{2}$/.test(cycleId)) {
      throw new HttpError(400, 'Valid cycleId (YYYY-MM) is required.');
    }
    if (!tenantId) {
      throw new HttpError(400, 'tenantId is required.');
    }
    if (!Array.isArray(body.items) || body.items.length === 0) {
      throw new HttpError(400, 'At least one move-in item is required.');
    }

    const [cycleSnap, tenantSnap] = await Promise.all([
      db.collection(COLLECTIONS.CYCLES).doc(cycleId).get(),
      db.collection(COLLECTIONS.TENANTS).doc(tenantId).get(),
    ]);

    if (!cycleSnap.exists) {
      throw new HttpError(404, `Billing cycle ${cycleId} not found.`);
    }
    if (!tenantSnap.exists) {
      throw new HttpError(404, 'Tenant not found.');
    }

    const now = new Date().toISOString();
    const batch = db.batch();
    const createdBillIds = [];

    body.items.slice(0, 20).forEach((item, idx) => {
      const label = assertNonEmptyString(item?.label, `items[${idx}].label`, 100);
      const amountSen = parseIntSen(item?.amountSen, `items[${idx}].amountSen`, {
        allowNegative: false,
      });

      const billRef = db.collection(COLLECTIONS.BILL_ITEMS).doc();
      createdBillIds.push(billRef.id);
      batch.set(billRef, {
        id: billRef.id,
        cycleId,
        type: 'misc',
        splitMode: 'individual',
        label,
        totalAmountSen: amountSen,
        participantIds: [],
        tenantId,
        paidByTenantId: null,
        templateId: null,
        sourceCycleId: null,
        isCarryOver: false,
        creditsDeposit: Boolean(item?.creditsDeposit),
        billProofFileId: null,
        billProofName: null,
        billProofMimeType: null,
        notes: '',
        sortOrder: 200 + idx,
        createdAt: now,
        updatedAt: now,
      });
    });

    await batch.commit();
    return res.status(201).json({ createdBillIds });
  } catch (err) {
    return next(err);
  }
});

/**
 * Writes payer MOVE_IN deposit credit and optional equal redistribution payouts across existing
 * deposit holders. Caller MUST have already read `payerSnap` and every `recipientSnap` in `tx`.
 */
function applyDepositCreditAndRedistributionInTx({
  tx,
  payerId,
  payerName,
  payerCurrentDepositSen,
  creditDepositSen,
  recipientSnaps,
  cycleId = null,
  submissionId = null,
  applyBillCreditToRecipients = false,
  note = '',
  now,
}) {
  const validRecipientIds = recipientSnaps.map((s) => s.id);
  const splitCount = validRecipientIds.length > 0 ? validRecipientIds.length : null;
  const payerRef = db.collection(COLLECTIONS.TENANTS).doc(payerId);

  const payerDepTxRef = db.collection(COLLECTIONS.DEPOSIT_TRANSACTIONS).doc();
  const payerRecord = stripUndefined({
    id: payerDepTxRef.id,
    tenantId: payerId,
    type: 'MOVE_IN',
    amountSen: creditDepositSen,
    label: splitCount
      ? `Move-in deposit (split among ${splitCount} existing holders)`
      : submissionId
        ? 'Move-in deposit credited on payment confirmation'
        : 'Move-in deposit credited',
    cycleId: cycleId || null,
    submissionId: submissionId || null,
    note: note || '',
    splitCount,
    createdBy: PUBLIC_ADMIN_ACTOR,
    createdAt: now,
  });

  tx.set(payerDepTxRef, payerRecord);
  tx.update(payerRef, {
    depositBalanceSen: Math.round(payerCurrentDepositSen) + creditDepositSen,
    updatedAt: now,
  });

  const shares = splitCount
    ? computeDepositRedistribution(creditDepositSen, validRecipientIds)
    : {};
  const createdTransactions = [payerRecord];

  for (const recipientSnap of recipientSnaps) {
    const shareSen = Math.round(Number(shares[recipientSnap.id] ?? 0));
    if (shareSen <= 0) continue;

    const currentBal = Math.round(Number(recipientSnap.data()?.depositBalanceSen ?? 0));
    const depTxRef = db.collection(COLLECTIONS.DEPOSIT_TRANSACTIONS).doc();
    const recRecord = stripUndefined({
      id: depTxRef.id,
      tenantId: recipientSnap.id,
      type: 'REFUND',
      amountSen: -shareSen,
      payoutCreditSen: shareSen,
      sourceTenantId: payerId,
      sourceTenantName: payerName,
      sourceDepositTotalSen: creditDepositSen,
      splitCount,
      label: `Deposit share from ${payerName} (${formatCompactRm(creditDepositSen)} ÷ ${splitCount})`,
      note: note || `Gets +${formatRm(shareSen)} from ${payerName}'s move-in deposit`,
      cycleId: cycleId || null,
      submissionId: submissionId || null,
      createdBy: PUBLIC_ADMIN_ACTOR,
      createdAt: now,
    });

    tx.set(depTxRef, recRecord);
    tx.update(recipientSnap.ref, {
      depositBalanceSen: currentBal - shareSen,
      updatedAt: now,
    });
    createdTransactions.push(recRecord);

    if (applyBillCreditToRecipients && cycleId) {
      const creditBillRef = db.collection(COLLECTIONS.BILL_ITEMS).doc();
      tx.set(
        creditBillRef,
        stripUndefined({
          id: creditBillRef.id,
          cycleId,
          type: 'misc',
          splitMode: 'individual',
          label: `Deposit share credit (${payerName})`,
          totalAmountSen: -shareSen,
          participantIds: [],
          tenantId: recipientSnap.id,
          paidByTenantId: null,
          templateId: null,
          sourceCycleId: null,
          sourceSubmissionId: submissionId || null,
          isCarryOver: false,
          creditsDeposit: false,
          billProofFileId: null,
          billProofName: null,
          billProofMimeType: null,
          notes: `Gets +${formatRm(shareSen)} (${formatCompactRm(creditDepositSen)} ÷ ${splitCount}) from ${payerName}'s deposit`,
          sortOrder: 900,
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
  }

  return createdTransactions;
}

async function commitBatchedDeletes(refs) {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < refs.length; i += CHUNK_SIZE) {
    const batch = db.batch();
    for (const ref of refs.slice(i, i + CHUNK_SIZE)) {
      batch.delete(ref);
    }
    await batch.commit();
  }
}

router.patch('/cycles/:cycleId', async (req, res, next) => {
  try {
    const cycleId = req.params.cycleId;
    const ref = db.collection(COLLECTIONS.CYCLES).doc(cycleId);
    const snap = await ref.get();
    if (!snap.exists) {
      throw new HttpError(404, `Billing cycle ${cycleId} not found.`);
    }

    const current = snap.data();
    const body = req.body || {};
    const patch = {};

    if (body.label !== undefined) {
      patch.label = assertNonEmptyString(body.label, 'label', 60);
    }
    if (body.dueDate !== undefined) {
      patch.dueDate = assertNonEmptyString(body.dueDate, 'dueDate', 20);
    }
    if (body.status !== undefined) {
      if (body.status !== 'open' && body.status !== 'closed') {
        throw new HttpError(400, 'status must be open or closed.');
      }
      patch.status = body.status;
    }
    if (body.roundingMode !== undefined) {
      if (!VALID_ROUNDING_MODES.has(body.roundingMode)) {
        throw new HttpError(400, 'Invalid roundingMode.');
      }
      patch.roundingMode = body.roundingMode;
    }
    if (body.notes !== undefined) {
      patch.notes = String(body.notes ?? '').trim().slice(0, 500);
    }

    const updated = {
      ...current,
      ...patch,
      id: cycleId,
      updatedAt: new Date().toISOString(),
    };

    await ref.set(updated, { merge: true });
    return res.json(updated);
  } catch (err) {
    return next(err);
  }
});

router.delete('/cycles/:cycleId', async (req, res, next) => {
  try {
    const cycleId = String(req.params.cycleId || '').trim();
    if (!/^\d{4}-\d{2}$/.test(cycleId)) {
      throw new HttpError(400, 'Valid cycleId (YYYY-MM) is required.');
    }

    const cycleRef = db.collection(COLLECTIONS.CYCLES).doc(cycleId);
    const cycleSnap = await cycleRef.get();
    if (!cycleSnap.exists) {
      throw new HttpError(404, `Billing cycle ${cycleId} not found.`);
    }

    const removeCarryOvers =
      req.query.removeCarryOvers === 'true' || req.body?.removeCarryOvers === true;

    const [
      billsSnap,
      ledgerSnap,
      subsSnap,
      privSubsSnap,
      referencingCyclesSnap,
      carryOverBillsSnap,
    ] = await Promise.all([
      db.collection(COLLECTIONS.BILL_ITEMS).where('cycleId', '==', cycleId).get(),
      db.collection(COLLECTIONS.LEDGER_TRANSACTIONS).where('cycleId', '==', cycleId).get(),
      db.collection(COLLECTIONS.PAYMENT_SUBMISSIONS).where('cycleId', '==', cycleId).get(),
      db.collection(COLLECTIONS.PAYMENT_SUBMISSION_PRIVATE).where('cycleId', '==', cycleId).get(),
      db.collection(COLLECTIONS.CYCLES).where('rolloverAppliedFromCycleId', '==', cycleId).get(),
      removeCarryOvers
        ? db.collection(COLLECTIONS.BILL_ITEMS).where('sourceCycleId', '==', cycleId).get()
        : Promise.resolve({ docs: [] }),
    ]);

    const fileIdsToDelete = new Set();
    for (const d of billsSnap.docs) {
      const fId = d.data()?.billProofFileId;
      if (typeof fId === 'string' && fId.trim()) fileIdsToDelete.add(fId.trim());
    }
    for (const d of privSubsSnap.docs) {
      const fId = d.data()?.receiptFileId;
      if (typeof fId === 'string' && fId.trim()) fileIdsToDelete.add(fId.trim());
    }

    const refsToDelete = [
      cycleRef,
      ...billsSnap.docs.map((d) => d.ref),
      ...ledgerSnap.docs.map((d) => d.ref),
      ...subsSnap.docs.map((d) => d.ref),
      ...privSubsSnap.docs.map((d) => d.ref),
    ];

    const seenPaths = new Set(refsToDelete.map((r) => r.path));
    if (removeCarryOvers) {
      for (const d of carryOverBillsSnap.docs) {
        if (d.data()?.isCarryOver === true && !seenPaths.has(d.ref.path)) {
          seenPaths.add(d.ref.path);
          refsToDelete.push(d.ref);
        }
      }
    }

    await commitBatchedDeletes(refsToDelete);

    if (referencingCyclesSnap.docs.length > 0) {
      const now = new Date().toISOString();
      const batch = db.batch();
      for (const docSnap of referencingCyclesSnap.docs) {
        if (docSnap.id !== cycleId) {
          batch.update(docSnap.ref, { rolloverAppliedFromCycleId: null, updatedAt: now });
        }
      }
      await batch.commit();
    }

    for (const fId of fileIdsToDelete) {
      await deleteBinaryFileIfExists(fId);
    }

    return res.json({
      ok: true,
      deletedCycleId: cycleId,
      deletedCount: refsToDelete.length,
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/cycles/:cycleId/bills', async (req, res, next) => {
  let uploadedProofId = null;
  try {
    const cycleId = req.params.cycleId;
    const cycleSnap = await db.collection(COLLECTIONS.CYCLES).doc(cycleId).get();
    if (!cycleSnap.exists) {
      throw new HttpError(404, `Billing cycle ${cycleId} not found.`);
    }

    const body = req.body || {};
    if (!VALID_BILL_TYPES.has(body.type)) {
      throw new HttpError(400, 'Invalid bill item type.');
    }

    const label = assertNonEmptyString(body.label, 'label', 120);
    const totalAmountSen = parseIntSen(body.totalAmountSen, 'totalAmountSen', {
      allowNegative: true,
    });
    const splitMode =
      body.splitMode && VALID_MISC_SPLIT_MODES.has(body.splitMode) ? body.splitMode : undefined;
    const participantIds = sanitizeStringArray(body.participantIds, 30, 64);
    const tenantId =
      typeof body.tenantId === 'string' && body.tenantId.trim() ? body.tenantId.trim() : null;
    const paidByTenantId =
      typeof body.paidByTenantId === 'string' && body.paidByTenantId.trim()
        ? body.paidByTenantId.trim()
        : null;
    const roundingMode =
      body.roundingMode && VALID_ROUNDING_MODES.has(body.roundingMode)
        ? body.roundingMode
        : undefined;
    const manualOverrides = sanitizeManualOverrides(body.manualOverrides);
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';

    let billProofFileId = null;
    let billProofName = null;
    let billProofMimeType = null;

    if (body.billProof && typeof body.billProof === 'object') {
      const saved = await saveBinaryFile({
        kind: 'utility_bill',
        fileName: body.billProof.fileName,
        mimeType: body.billProof.mimeType,
        fileBase64: body.billProof.fileBase64,
        cycleId,
        allowedMimes: ALLOWED_RECEIPT_MIMES,
      });
      uploadedProofId = saved.id;
      billProofFileId = saved.id;
      billProofName = saved.fileName;
      billProofMimeType = saved.mimeType;
    }

    const existingBillsSnap = await db
      .collection(COLLECTIONS.BILL_ITEMS)
      .where('cycleId', '==', cycleId)
      .get();
    const maxSort = existingBillsSnap.docs.reduce(
      (max, d) => Math.max(max, Number(d.data()?.sortOrder ?? 0)),
      0,
    );
    const sortOrder =
      typeof body.sortOrder === 'number' && Number.isFinite(body.sortOrder)
        ? Math.round(body.sortOrder)
        : maxSort + 10;

    const now = new Date().toISOString();
    const ref = db.collection(COLLECTIONS.BILL_ITEMS).doc();
    const billItem = stripUndefined({
      id: ref.id,
      cycleId,
      type: body.type,
      label,
      totalAmountSen,
      ...(splitMode ? { splitMode } : {}),
      participantIds,
      tenantId,
      paidByTenantId,
      ...(roundingMode ? { roundingMode } : {}),
      ...(manualOverrides ? { manualOverrides } : {}),
      templateId:
        typeof body.templateId === 'string' && body.templateId.trim()
          ? body.templateId.trim()
          : null,
      sourceCycleId:
        typeof body.sourceCycleId === 'string' && body.sourceCycleId.trim()
          ? body.sourceCycleId.trim()
          : null,
      isCarryOver: Boolean(body.isCarryOver),
      creditsDeposit: Boolean(body.creditsDeposit),
      billProofFileId,
      billProofName,
      billProofMimeType,
      notes,
      sortOrder,
      createdAt: now,
      updatedAt: now,
    });

    await ref.set(billItem);
    uploadedProofId = null;

    return res.status(201).json(billItem);
  } catch (err) {
    if (uploadedProofId) {
      await deleteBinaryFileIfExists(uploadedProofId);
    }
    return next(err);
  }
});

router.patch('/cycles/:cycleId/bills/:billId', async (req, res, next) => {
  let uploadedProofId = null;
  try {
    const { cycleId, billId } = req.params;
    const ref = db.collection(COLLECTIONS.BILL_ITEMS).doc(billId);
    const snap = await ref.get();
    if (!snap.exists || snap.data()?.cycleId !== cycleId) {
      throw new HttpError(404, 'Bill item not found in this billing cycle.');
    }

    const current = snap.data();
    const body = req.body || {};
    const patch = {};

    if (body.type !== undefined) {
      if (!VALID_BILL_TYPES.has(body.type)) {
        throw new HttpError(400, 'Invalid bill item type.');
      }
      patch.type = body.type;
    }
    if (body.label !== undefined) {
      patch.label = assertNonEmptyString(body.label, 'label', 120);
    }
    if (body.totalAmountSen !== undefined) {
      patch.totalAmountSen = parseIntSen(body.totalAmountSen, 'totalAmountSen', {
        allowNegative: true,
      });
    }
    if (body.splitMode !== undefined) {
      if (body.splitMode === null) {
        patch.splitMode = undefined;
      } else if (VALID_MISC_SPLIT_MODES.has(body.splitMode)) {
        patch.splitMode = body.splitMode;
      } else {
        throw new HttpError(400, 'Invalid splitMode.');
      }
    }
    if (body.participantIds !== undefined) {
      patch.participantIds = sanitizeStringArray(body.participantIds, 30, 64);
    }
    if (body.tenantId !== undefined) {
      patch.tenantId =
        typeof body.tenantId === 'string' && body.tenantId.trim() ? body.tenantId.trim() : null;
    }
    if (body.paidByTenantId !== undefined) {
      patch.paidByTenantId =
        typeof body.paidByTenantId === 'string' && body.paidByTenantId.trim()
          ? body.paidByTenantId.trim()
          : null;
    }
    if (body.roundingMode !== undefined) {
      if (body.roundingMode === null) {
        patch.roundingMode = undefined;
      } else if (VALID_ROUNDING_MODES.has(body.roundingMode)) {
        patch.roundingMode = body.roundingMode;
      } else {
        throw new HttpError(400, 'Invalid roundingMode.');
      }
    }
    if (body.manualOverrides !== undefined) {
      patch.manualOverrides = sanitizeManualOverrides(body.manualOverrides) || {};
    }
    if (body.isCarryOver !== undefined) {
      patch.isCarryOver = Boolean(body.isCarryOver);
    }
    if (body.creditsDeposit !== undefined) {
      patch.creditsDeposit = Boolean(body.creditsDeposit);
    }
    if (body.notes !== undefined) {
      patch.notes = String(body.notes ?? '').trim().slice(0, 500);
    }
    if (body.sortOrder !== undefined) {
      patch.sortOrder = parseSortOrder(body.sortOrder);
    }

    const previousProofFileId = current.billProofFileId || null;
    let shouldDeleteOldProof = false;

    if (body.billProof && typeof body.billProof === 'object') {
      const saved = await saveBinaryFile({
        kind: 'utility_bill',
        fileName: body.billProof.fileName,
        mimeType: body.billProof.mimeType,
        fileBase64: body.billProof.fileBase64,
        cycleId,
        allowedMimes: ALLOWED_RECEIPT_MIMES,
      });
      uploadedProofId = saved.id;
      patch.billProofFileId = saved.id;
      patch.billProofName = saved.fileName;
      patch.billProofMimeType = saved.mimeType;
      if (previousProofFileId && previousProofFileId !== saved.id) {
        shouldDeleteOldProof = true;
      }
    } else if (body.removeBillProof === true || body.billProof === null) {
      patch.billProofFileId = null;
      patch.billProofName = null;
      patch.billProofMimeType = null;
      if (previousProofFileId) {
        shouldDeleteOldProof = true;
      }
    }

    const updated = stripUndefined({
      ...current,
      ...patch,
      id: billId,
      cycleId,
      updatedAt: new Date().toISOString(),
    });

    await ref.set(updated);
    uploadedProofId = null;

    if (shouldDeleteOldProof && previousProofFileId) {
      await deleteBinaryFileIfExists(previousProofFileId);
    }

    return res.json(updated);
  } catch (err) {
    if (uploadedProofId) {
      await deleteBinaryFileIfExists(uploadedProofId);
    }
    return next(err);
  }
});

router.delete('/cycles/:cycleId/bills/:billId', async (req, res, next) => {
  try {
    const { cycleId, billId } = req.params;
    const ref = db.collection(COLLECTIONS.BILL_ITEMS).doc(billId);
    const snap = await ref.get();
    if (!snap.exists || snap.data()?.cycleId !== cycleId) {
      throw new HttpError(404, 'Bill item not found in this billing cycle.');
    }

    const data = snap.data();
    await ref.delete();
    if (data?.billProofFileId) {
      await deleteBinaryFileIfExists(data.billProofFileId);
    }
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// Payment Submissions Review (List / Confirm / Reject / Reverse / Prune File)
// Public `payment_submissions` holds ONLY non-PII status; receipt/OCR details live in
// server-only `payment_submission_private`.
// ============================================================================

router.get('/submissions', async (_req, res, next) => {
  try {
    const [pubSnap, privSnap] = await Promise.all([
      db.collection(COLLECTIONS.PAYMENT_SUBMISSIONS).get(),
      db.collection(COLLECTIONS.PAYMENT_SUBMISSION_PRIVATE).get(),
    ]);
    const privById = new Map(privSnap.docs.map((d) => [d.id, d.data()]));
    const items = pubSnap.docs
      .map((d) => mergePaymentSubmission({ id: d.id, ...d.data() }, privById.get(d.id)))
      .sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));
    return res.json(items);
  } catch (err) {
    return next(err);
  }
});

router.post('/submissions/:id/confirm', async (req, res, next) => {
  try {
    const submissionId = req.params.id;
    const body = req.body || {};

    if (body.mode !== 'CONFIRMED_FULL' && body.mode !== 'CONFIRMED_PARTIAL') {
      throw new HttpError(400, 'mode must be CONFIRMED_FULL or CONFIRMED_PARTIAL.');
    }

    const confirmedAmountSen = parseIntSen(body.confirmedAmountSen, 'confirmedAmountSen', {
      allowNegative: false,
      allowZero: false,
    });

    const creditDepositSen =
      body.creditDepositSen !== undefined && body.creditDepositSen !== null
        ? parseIntSen(body.creditDepositSen, 'creditDepositSen', { allowNegative: false })
        : 0;

    const rawRecipientIds = sanitizeStringArray(body.redistributeDepositToTenantIds, 30, 64);
    const applyBillCreditToRecipients = Boolean(body.applyBillCreditToRecipients);
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';

    const updatedSubmission = await db.runTransaction(async (tx) => {
      const subRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSIONS).doc(submissionId);
      const privRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSION_PRIVATE).doc(submissionId);
      const subSnap = await tx.get(subRef);
      if (!subSnap.exists) {
        throw new HttpError(404, 'Payment submission not found.');
      }

      const sub = subSnap.data();
      if (sub.status !== 'PENDING_REVIEW') {
        throw new HttpError(
          409,
          `Cannot confirm submission in status ${sub.status}. Only PENDING_REVIEW submissions can be confirmed.`,
        );
      }

      // ALL transaction reads MUST execute before any writes
      const tenantRef = db.collection(COLLECTIONS.TENANTS).doc(sub.tenantId);
      const recipientIds =
        creditDepositSen > 0 ? rawRecipientIds.filter((id) => id !== sub.tenantId) : [];
      const recipientRefs = recipientIds.map((id) => db.collection(COLLECTIONS.TENANTS).doc(id));

      const [tenantSnap, privSnap, ...recipientSnapsRaw] = await Promise.all([
        tx.get(tenantRef),
        tx.get(privRef),
        ...recipientRefs.map((ref) => tx.get(ref)),
      ]);
      if (!tenantSnap.exists) {
        throw new HttpError(404, 'Associated tenant record not found.');
      }

      const recipientSnaps = recipientSnapsRaw.filter((s) => s.exists);

      const now = new Date().toISOString();
      const ledgerRef = db.collection(COLLECTIONS.LEDGER_TRANSACTIONS).doc();

      tx.set(ledgerRef, {
        id: ledgerRef.id,
        cycleId: sub.cycleId,
        tenantId: sub.tenantId,
        type: 'RECEIPT_CONFIRM',
        amountSen: confirmedAmountSen,
        submissionId: subRef.id,
        relatedTransactionId: null,
        note: note || '',
        createdBy: PUBLIC_ADMIN_ACTOR,
        createdAt: now,
      });

      const patch = {
        status: body.mode,
        confirmedAmountSen,
        ledgerTransactionId: ledgerRef.id,
        reviewedBy: PUBLIC_ADMIN_ACTOR,
        reviewedAt: now,
        updatedAt: now,
      };
      tx.update(subRef, patch);

      if (privSnap.exists) {
        tx.update(privRef, { reviewedByEmail: req.admin.email, updatedAt: now });
      }

      if (creditDepositSen > 0) {
        const payerData = tenantSnap.data() || {};
        applyDepositCreditAndRedistributionInTx({
          tx,
          payerId: sub.tenantId,
          payerName: String(payerData.name || sub.tenantName || 'New tenant'),
          payerCurrentDepositSen: Number(payerData.depositBalanceSen ?? 0),
          creditDepositSen,
          recipientSnaps,
          cycleId: sub.cycleId,
          submissionId: subRef.id,
          applyBillCreditToRecipients,
          note,
          now,
        });
      }

      return mergePaymentSubmission({ ...sub, ...patch, id: subRef.id }, privSnap.data());
    });

    return res.json(updatedSubmission);
  } catch (err) {
    return next(err);
  }
});

router.post('/submissions/:id/reject', async (req, res, next) => {
  try {
    const submissionId = req.params.id;
    const body = req.body || {};

    if (!VALID_REJECTION_REASONS.has(body.reasonCode)) {
      throw new HttpError(400, 'Valid rejection reasonCode is required.');
    }

    const rejectionNote =
      typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 500) : null;

    const updatedSubmission = await db.runTransaction(async (tx) => {
      const subRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSIONS).doc(submissionId);
      const privRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSION_PRIVATE).doc(submissionId);
      const [subSnap, privSnap] = await Promise.all([tx.get(subRef), tx.get(privRef)]);
      if (!subSnap.exists) {
        throw new HttpError(404, 'Payment submission not found.');
      }

      const sub = subSnap.data();
      if (sub.status !== 'PENDING_REVIEW') {
        throw new HttpError(409, `Cannot reject submission in status ${sub.status}.`);
      }

      const now = new Date().toISOString();
      const patch = {
        status: 'REJECTED',
        confirmedAmountSen: 0,
        rejectionReasonCode: body.reasonCode,
        rejectionNote,
        reviewedBy: PUBLIC_ADMIN_ACTOR,
        reviewedAt: now,
        updatedAt: now,
      };

      tx.update(subRef, patch);
      if (privSnap.exists) {
        tx.update(privRef, { reviewedByEmail: req.admin.email, updatedAt: now });
      }
      return mergePaymentSubmission({ ...sub, ...patch, id: subRef.id }, privSnap.data());
    });

    return res.json(updatedSubmission);
  } catch (err) {
    return next(err);
  }
});

router.post('/submissions/:id/reverse', async (req, res, next) => {
  try {
    const submissionId = req.params.id;
    const body = req.body || {};
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';

    const updatedSubmission = await db.runTransaction(async (tx) => {
      const subRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSIONS).doc(submissionId);
      const privRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSION_PRIVATE).doc(submissionId);
      const depositsQuery = db
        .collection(COLLECTIONS.DEPOSIT_TRANSACTIONS)
        .where('submissionId', '==', submissionId);
      const linkedBillsQuery = db
        .collection(COLLECTIONS.BILL_ITEMS)
        .where('sourceSubmissionId', '==', submissionId);

      const [subSnap, privSnap, depositsSnap, linkedBillsSnap] = await Promise.all([
        tx.get(subRef),
        tx.get(privRef),
        tx.get(depositsQuery),
        tx.get(linkedBillsQuery),
      ]);
      if (!subSnap.exists) {
        throw new HttpError(404, 'Payment submission not found.');
      }

      const sub = subSnap.data();
      if (sub.status !== 'CONFIRMED_FULL' && sub.status !== 'CONFIRMED_PARTIAL') {
        throw new HttpError(
          409,
          `Cannot reverse submission in status ${sub.status}. Only confirmed receipts can be reversed.`,
        );
      }

      const confirmedSen = Math.round(Number(sub.confirmedAmountSen ?? 0));
      if (confirmedSen <= 0) {
        throw new HttpError(409, 'Confirmed amount is zero; nothing to reverse.');
      }

      // Group net deposit deltas BY tenantId (covers both payer MOVE_IN and recipient REFUND splits)
      const netDeltaByTenantId = new Map();
      for (const d of depositsSnap.docs) {
        const data = d.data() || {};
        const tId = String(data.tenantId || '');
        if (!tId) continue;
        const delta = Math.round(Number(data.amountSen ?? 0));
        netDeltaByTenantId.set(tId, (netDeltaByTenantId.get(tId) || 0) + delta);
      }

      const affectedTenantIds = [...netDeltaByTenantId.entries()]
        .filter(([, net]) => net !== 0)
        .map(([tId]) => tId);

      // Read all affected tenant docs BEFORE any writes
      const affectedTenantSnaps =
        affectedTenantIds.length > 0
          ? await Promise.all(
              affectedTenantIds.map((id) => tx.get(db.collection(COLLECTIONS.TENANTS).doc(id))),
            )
          : [];

      const now = new Date().toISOString();
      const revTxRef = db.collection(COLLECTIONS.LEDGER_TRANSACTIONS).doc();

      tx.set(revTxRef, {
        id: revTxRef.id,
        cycleId: sub.cycleId,
        tenantId: sub.tenantId,
        type: 'REVERSAL',
        amountSen: -confirmedSen,
        submissionId: subRef.id,
        relatedTransactionId: sub.ledgerTransactionId || null,
        note: note || 'Admin reversed confirmed payment receipt',
        createdBy: PUBLIC_ADMIN_ACTOR,
        createdAt: now,
      });

      for (const tSnap of affectedTenantSnaps) {
        if (!tSnap.exists) continue;
        const netDelta = netDeltaByTenantId.get(tSnap.id) || 0;
        if (netDelta === 0) continue;

        const currentDeposit = Math.round(Number(tSnap.data()?.depositBalanceSen ?? 0));
        const adjRef = db.collection(COLLECTIONS.DEPOSIT_TRANSACTIONS).doc();
        tx.set(adjRef, {
          id: adjRef.id,
          tenantId: tSnap.id,
          type: 'ADJUSTMENT',
          amountSen: -netDelta,
          label:
            netDelta > 0
              ? 'Move-in deposit credit reversed (receipt undone)'
              : 'Deposit share refund reversed (receipt undone)',
          cycleId: sub.cycleId,
          submissionId: subRef.id,
          note: note || '',
          createdBy: PUBLIC_ADMIN_ACTOR,
          createdAt: now,
        });
        tx.update(tSnap.ref, {
          depositBalanceSen: currentDeposit - netDelta,
          updatedAt: now,
        });
      }

      // Remove any auto-created deposit-share bill credits tied to this submission
      for (const billSnap of linkedBillsSnap.docs) {
        tx.delete(billSnap.ref);
      }

      const patch = {
        status: 'REVERSED',
        reviewedBy: PUBLIC_ADMIN_ACTOR,
        reviewedAt: now,
        updatedAt: now,
      };

      tx.update(subRef, patch);
      if (privSnap.exists) {
        tx.update(privRef, { reviewedByEmail: req.admin.email, updatedAt: now });
      }
      return mergePaymentSubmission({ ...sub, ...patch, id: subRef.id }, privSnap.data());
    });

    return res.json(updatedSubmission);
  } catch (err) {
    return next(err);
  }
});

router.patch('/submissions/:id/rescan', async (req, res, next) => {
  try {
    const submissionId = req.params.id;
    const rawOcr = req.body?.ocrResult;
    if (!rawOcr || typeof rawOcr !== 'object') {
      throw new HttpError(400, 'ocrResult object is required.');
    }

    const subRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSIONS).doc(submissionId);
    const privRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSION_PRIVATE).doc(submissionId);
    const [subSnap, privSnap] = await Promise.all([subRef.get(), privRef.get()]);
    if (!subSnap.exists) {
      throw new HttpError(404, 'Payment submission not found.');
    }

    const sub = subSnap.data() || {};
    const priv = privSnap.exists ? privSnap.data() || {} : {};
    const incomingRef = rawOcr.normalizedReferenceId || rawOcr.referenceId || null;

    const duplicateCheck = await detectServerDuplicate({
      db,
      collections: COLLECTIONS,
      fileSha256: priv.fileSha256 || sub.fileSha256 || '',
      incomingRefId: incomingRef,
      excludeSubmissionId: submissionId,
    });

    const ocrResult = sanitizePrivateOcrResult(rawOcr, duplicateCheck);
    const ocrSummaryBadge = buildPublicOcrSummaryBadge(ocrResult);
    const now = new Date().toISOString();

    // STRICT INVARIANT: Re-scan updates ONLY OCR metadata — never alters status,
    // confirmedAmountSen, ledgerTransactionId, or tenant balances.
    const batch = db.batch();
    batch.update(subRef, { ocrSummaryBadge, updatedAt: now });
    if (privSnap.exists) {
      batch.update(privRef, { ocrResult, ocrPending: false, updatedAt: now });
    } else {
      batch.set(privRef, {
        submissionId,
        cycleId: sub.cycleId,
        tenantId: sub.tenantId,
        receiptFileId: sub.receiptFileId || null,
        ocrResult,
        ocrPending: false,
        createdAt: now,
        updatedAt: now,
      });
    }
    await batch.commit();

    return res.json(
      mergePaymentSubmission(
        { ...sub, ocrSummaryBadge, updatedAt: now, id: subRef.id },
        { ...priv, ocrResult, ocrPending: false, updatedAt: now },
      ),
    );
  } catch (err) {
    return next(err);
  }
});

router.delete('/submissions/:id/file', async (req, res, next) => {
  try {
    const submissionId = req.params.id;
    const subRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSIONS).doc(submissionId);
    const privRef = db.collection(COLLECTIONS.PAYMENT_SUBMISSION_PRIVATE).doc(submissionId);
    const [snap, privSnap] = await Promise.all([subRef.get(), privRef.get()]);
    if (!snap.exists) {
      throw new HttpError(404, 'Payment submission not found.');
    }

    const fileId = privSnap.data()?.receiptFileId || snap.data()?.receiptFileId;
    if (fileId) {
      await deleteBinaryFileIfExists(fileId);
    }

    const now = new Date().toISOString();
    await subRef.update({ hasReceiptFile: false, updatedAt: now });
    if (privSnap.exists) {
      await privRef.update({ receiptFileId: '', updatedAt: now });
    }

    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// Manual Payments & Deposit Vault Ledger
// ============================================================================

router.post('/payments/manual', async (req, res, next) => {
  try {
    const body = req.body || {};
    const cycleId = typeof body.cycleId === 'string' ? body.cycleId.trim() : '';
    const tenantId = typeof body.tenantId === 'string' ? body.tenantId.trim() : '';

    if (!/^\d{4}-\d{2}$/.test(cycleId)) {
      throw new HttpError(400, 'Valid cycleId (YYYY-MM) is required.');
    }
    if (!tenantId) {
      throw new HttpError(400, 'tenantId is required.');
    }

    const amountSen = parseIntSen(body.amountSen, 'amountSen', {
      allowNegative: false,
      allowZero: false,
    });
    const creditDepositSen =
      body.creditDepositSen !== undefined && body.creditDepositSen !== null
        ? parseIntSen(body.creditDepositSen, 'creditDepositSen', { allowNegative: false })
        : 0;
    const rawRecipientIds = sanitizeStringArray(body.redistributeDepositToTenantIds, 30, 64);
    const applyBillCreditToRecipients = Boolean(body.applyBillCreditToRecipients);
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';

    const txDoc = await db.runTransaction(async (tx) => {
      const cycleRef = db.collection(COLLECTIONS.CYCLES).doc(cycleId);
      const tenantRef = db.collection(COLLECTIONS.TENANTS).doc(tenantId);
      const recipientIds =
        creditDepositSen > 0 ? rawRecipientIds.filter((id) => id !== tenantId) : [];
      const recipientRefs = recipientIds.map((id) => db.collection(COLLECTIONS.TENANTS).doc(id));

      const [cycleSnap, tenantSnap, ...recipientSnapsRaw] = await Promise.all([
        tx.get(cycleRef),
        tx.get(tenantRef),
        ...recipientRefs.map((ref) => tx.get(ref)),
      ]);
      if (!cycleSnap.exists) {
        throw new HttpError(404, `Billing cycle ${cycleId} not found.`);
      }
      if (!tenantSnap.exists) {
        throw new HttpError(404, 'Tenant not found.');
      }

      const recipientSnaps = recipientSnapsRaw.filter((s) => s.exists);
      const now = new Date().toISOString();
      const txRef = db.collection(COLLECTIONS.LEDGER_TRANSACTIONS).doc();
      const record = {
        id: txRef.id,
        cycleId,
        tenantId,
        type: 'MANUAL_PAYMENT',
        amountSen,
        submissionId: null,
        relatedTransactionId: null,
        note,
        createdBy: PUBLIC_ADMIN_ACTOR,
        createdAt: now,
      };
      tx.set(txRef, record);

      if (creditDepositSen > 0) {
        const payerData = tenantSnap.data() || {};
        applyDepositCreditAndRedistributionInTx({
          tx,
          payerId: tenantId,
          payerName: String(payerData.name || 'New tenant'),
          payerCurrentDepositSen: Number(payerData.depositBalanceSen ?? 0),
          creditDepositSen,
          recipientSnaps,
          cycleId,
          submissionId: null,
          applyBillCreditToRecipients,
          note,
          now,
        });
      }

      return record;
    });

    return res.status(201).json(txDoc);
  } catch (err) {
    return next(err);
  }
});

router.post('/deposits/buy-in', async (req, res, next) => {
  try {
    const body = req.body || {};
    const payerTenantId = typeof body.payerTenantId === 'string' ? body.payerTenantId.trim() : '';
    if (!payerTenantId) {
      throw new HttpError(400, 'payerTenantId is required.');
    }

    const amountSen = parseIntSen(body.amountSen, 'amountSen', {
      allowNegative: false,
      allowZero: false,
    });

    const recipientTenantIds = sanitizeStringArray(body.recipientTenantIds, 30, 64).filter(
      (id) => id !== payerTenantId,
    );
    if (recipientTenantIds.length === 0) {
      throw new HttpError(400, 'Select at least one existing deposit holder to split with.');
    }

    const cycleId =
      typeof body.cycleId === 'string' && /^\d{4}-\d{2}$/.test(body.cycleId.trim())
        ? body.cycleId.trim()
        : null;
    const applyBillCreditToRecipients = Boolean(body.applyBillCreditToRecipients);
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';

    const transactions = await db.runTransaction(async (tx) => {
      const payerRef = db.collection(COLLECTIONS.TENANTS).doc(payerTenantId);
      const recipientRefs = recipientTenantIds.map((id) => db.collection(COLLECTIONS.TENANTS).doc(id));
      const reads = [tx.get(payerRef), ...recipientRefs.map((r) => tx.get(r))];
      if (cycleId && applyBillCreditToRecipients) {
        reads.push(tx.get(db.collection(COLLECTIONS.CYCLES).doc(cycleId)));
      }

      const results = await Promise.all(reads);
      const payerSnap = results[0];
      const recipientSnapsRaw = results.slice(1, 1 + recipientRefs.length);
      const cycleSnap = cycleId && applyBillCreditToRecipients ? results[results.length - 1] : null;

      if (!payerSnap.exists) {
        throw new HttpError(404, 'New tenant not found.');
      }
      if (cycleId && applyBillCreditToRecipients && (!cycleSnap || !cycleSnap.exists)) {
        throw new HttpError(404, `Billing cycle ${cycleId} not found.`);
      }

      const recipientSnaps = recipientSnapsRaw.filter((s) => s.exists);
      if (recipientSnaps.length === 0) {
        throw new HttpError(400, 'No valid existing deposit holders found.');
      }

      const payerData = payerSnap.data() || {};
      const now = new Date().toISOString();

      return applyDepositCreditAndRedistributionInTx({
        tx,
        payerId: payerTenantId,
        payerName: String(payerData.name || 'New tenant'),
        payerCurrentDepositSen: Number(payerData.depositBalanceSen ?? 0),
        creditDepositSen: amountSen,
        recipientSnaps,
        cycleId,
        submissionId: null,
        applyBillCreditToRecipients,
        note,
        now,
      });
    });

    return res.status(201).json({ transactions });
  } catch (err) {
    return next(err);
  }
});

router.post('/deposits', async (req, res, next) => {
  try {
    const body = req.body || {};
    const tenantId = typeof body.tenantId === 'string' ? body.tenantId.trim() : '';
    if (!tenantId) {
      throw new HttpError(400, 'tenantId is required.');
    }
    if (!VALID_DEPOSIT_TYPES.has(body.type)) {
      throw new HttpError(400, 'Invalid deposit transaction type.');
    }

    const rawAmount = parseIntSen(body.amountSen, 'amountSen', {
      allowNegative: true,
      allowZero: false,
    });

    // Enforce consistent sign semantics by transaction type
    let signedAmountSen;
    if (body.type === 'MOVE_IN' || body.type === 'TOP_UP') {
      signedAmountSen = Math.abs(rawAmount);
    } else if (body.type === 'DEDUCTION' || body.type === 'REFUND') {
      signedAmountSen = -Math.abs(rawAmount);
    } else {
      signedAmountSen = rawAmount;
    }

    const label = assertNonEmptyString(body.label, 'label', 120);
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
    const cycleId =
      typeof body.cycleId === 'string' && /^\d{4}-\d{2}$/.test(body.cycleId.trim())
        ? body.cycleId.trim()
        : null;

    const depositTx = await db.runTransaction(async (tx) => {
      const tenantRef = db.collection(COLLECTIONS.TENANTS).doc(tenantId);
      const tenantSnap = await tx.get(tenantRef);
      if (!tenantSnap.exists) {
        throw new HttpError(404, 'Tenant not found.');
      }

      const currentBalance = Math.round(Number(tenantSnap.data()?.depositBalanceSen ?? 0));
      const nextBalance = currentBalance + signedAmountSen;
      const now = new Date().toISOString();

      const txRef = db.collection(COLLECTIONS.DEPOSIT_TRANSACTIONS).doc();
      const record = {
        id: txRef.id,
        tenantId,
        type: body.type,
        amountSen: signedAmountSen,
        label,
        cycleId,
        submissionId: null,
        note,
        createdBy: PUBLIC_ADMIN_ACTOR,
        createdAt: now,
      };

      tx.set(txRef, record);
      tx.update(tenantRef, {
        depositBalanceSen: nextBalance,
        updatedAt: now,
      });

      return record;
    });

    return res.status(201).json(depositTx);
  } catch (err) {
    return next(err);
  }
});

// ============================================================================
// Admin Push Notifications & WhatsApp Quick Upload Integration
// ============================================================================

router.get('/notifications', async (_req, res, next) => {
  try {
    const config = await getPublicPushConfig();
    return res.json(config);
  } catch (err) {
    return next(err);
  }
});

router.patch('/notifications', async (req, res, next) => {
  try {
    if (typeof req.body?.enabled !== 'boolean') {
      throw new HttpError(400, 'Boolean enabled field is required.');
    }
    const config = await setPushEnabled(req.body.enabled);
    return res.json(config);
  } catch (err) {
    return next(err);
  }
});

router.post('/notifications/subscribe', async (req, res, next) => {
  try {
    const result = await savePushSubscription({
      subscription: req.body?.subscription,
      label: req.body?.label,
    });
    return res.status(201).json(result);
  } catch (err) {
    return next(err);
  }
});

router.delete('/notifications/subscriptions/:id', async (req, res, next) => {
  try {
    const config = await removePushSubscription(req.params.id);
    return res.json(config);
  } catch (err) {
    return next(err);
  }
});

router.post('/notifications/test', async (_req, res, next) => {
  try {
    const result = await sendTestPushNotification();
    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

router.get('/integrations/quick-upload', async (_req, res, next) => {
  try {
    const config = await getQuickUploadConfig();
    return res.json(config);
  } catch (err) {
    return next(err);
  }
});

router.post('/integrations/quick-upload/rotate-key', async (_req, res, next) => {
  try {
    const result = await generateQuickUploadKey();
    return res.status(201).json(result);
  } catch (err) {
    return next(err);
  }
});

router.patch('/integrations/quick-upload', async (req, res, next) => {
  try {
    if (typeof req.body?.enabled !== 'boolean') {
      throw new HttpError(400, 'Boolean enabled field is required.');
    }
    const config = await setQuickUploadEnabled(req.body.enabled);
    return res.json(config);
  } catch (err) {
    return next(err);
  }
});

// Local route error handler for HttpError and StorageValidationError
router.use((err, _req, res, next) => {
  if (err instanceof HttpError) {
    return res.status(err.status).json({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
    });
  }
  if (err instanceof StorageValidationError) {
    return res.status(err.status).json({
      error: err.message,
      code: err.code,
    });
  }
  return next(err);
});

export default router;
