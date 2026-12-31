import { COLLECTIONS, db, DEFAULT_ADMIN_EMAILS } from './firebaseAdmin.js';

export const DEFAULT_MOVE_IN_FEE_TEMPLATE = [
  { id: 'ta-fee', label: 'TA FEE', amountSen: 11250, creditsDeposit: false, enabled: true },
  { id: 'deposit', label: 'Deposit', amountSen: 105000, creditsDeposit: true, enabled: true },
  { id: 'locker-key', label: 'Locker key', amountSen: 150, creditsDeposit: false, enabled: true },
];

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * Computes current cycle metadata in Malaysia time (`Asia/Kuala_Lumpur`, UTC+8).
 */
export function getCurrentMalaysiaCycleMeta(dueDayOfMonth = 1, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kuala_Lumpur',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = Number(parts.find((p) => p.type === 'year')?.value || now.getUTCFullYear());
  const month = Number(parts.find((p) => p.type === 'month')?.value || now.getUTCMonth() + 1);

  const monthPadded = String(month).padStart(2, '0');
  const id = `${year}-${monthPadded}`;
  const label = `${MONTH_NAMES[month - 1] || 'Month'} ${year}`;

  const lastDayOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const safeDueDay = Math.max(1, Math.min(lastDayOfMonth, Math.round(dueDayOfMonth || 1)));
  const dueDate = `${id}-${String(safeDueDay).padStart(2, '0')}`;

  return { id, label, dueDate };
}

/**
 * Returns the initial cycle metadata for a fresh ledger.
 * Advances December 2026 to January 2027 so new deployments start in January.
 */
export function getInitialCycleMeta(dueDayOfMonth = 1, now = new Date()) {
  const meta = getCurrentMalaysiaCycleMeta(dueDayOfMonth, now);
  if (meta.id === '2026-12') {
    const safeDueDay = Math.max(1, Math.min(31, Math.round(dueDayOfMonth || 1)));
    return {
      id: '2027-01',
      label: 'January 2027',
      dueDate: `2027-01-${String(safeDueDay).padStart(2, '0')}`,
    };
  }
  return meta;
}

/**
 * Non-PII public house configuration stored in `settings/house`.
 */
export function buildDefaultPublicHouseSettings(nowIso = new Date().toISOString()) {
  return {
    houseName: 'C-20-24',
    currency: 'MYR',
    bankName: 'CIMB',
    bankAccountLast4: '',
    hasDuitNowQr: false,
    defaultRoundingMode: 'smart',
    dueDayOfMonth: 1,
    moveInFeeTemplate: DEFAULT_MOVE_IN_FEE_TEMPLATE.map((item) => ({ ...item })),
    updatedAt: nowIso,
  };
}

/**
 * Server-only payout coordinates stored in `settings/payment_instructions` (never world-readable).
 */
export function buildDefaultPaymentInstructions(nowIso = new Date().toISOString()) {
  return {
    payeeName: 'Muhammad Aryan Aares',
    payeeAliases: ['MUHAMMAD ARYAN AARES', 'MUHAMMAD ARYAN A', 'ARYAN AARES'],
    bankName: 'CIMB',
    bankAccountNumber: '',
    bankAccountLast4: '',
    duitNowId: '',
    duitNowQrFileId: null,
    duitNowQrMimeType: null,
    updatedAt: nowIso,
  };
}

/**
 * Strictly projects only non-PII public fields for `settings/house` and `GET /api/house/overview`.
 */
export function toPublicHouseSettings(houseDoc, paymentInstructionsDoc = null) {
  const h = houseDoc || {};
  const p = paymentInstructionsDoc || {};
  const hasDuitNowQr =
    typeof p.duitNowQrFileId === 'string' && p.duitNowQrFileId.length > 0
      ? true
      : typeof h.hasDuitNowQr === 'boolean'
        ? h.hasDuitNowQr
        : Boolean(h.duitNowQrFileId);

  const rawName = String(h.houseName || '').trim();
  const houseName = !rawName || rawName === 'House Ledger' ? 'C-20-24' : rawName;

  return {
    houseName,
    currency: 'MYR',
    bankName: String(h.bankName ?? p.bankName ?? 'CIMB'),
    bankAccountLast4: String(h.bankAccountLast4 ?? p.bankAccountLast4 ?? ''),
    hasDuitNowQr,
    defaultRoundingMode:
      h.defaultRoundingMode === 'exact' || h.defaultRoundingMode === 'round_up_10'
        ? h.defaultRoundingMode
        : 'smart',
    dueDayOfMonth: Number.isFinite(h.dueDayOfMonth) ? Math.round(h.dueDayOfMonth) : 1,
    moveInFeeTemplate: Array.isArray(h.moveInFeeTemplate)
      ? h.moveInFeeTemplate
      : DEFAULT_MOVE_IN_FEE_TEMPLATE.map((item) => ({ ...item })),
    updatedAt: String(h.updatedAt || new Date().toISOString()),
  };
}

/**
 * Merges public `settings/house` and server-only `settings/payment_instructions`
 * exclusively for authenticated Admin & Tenant portal responses.
 */
export function mergeFullHouseSettings(houseDoc, paymentInstructionsDoc) {
  const pub = toPublicHouseSettings(houseDoc, paymentInstructionsDoc);
  const p = paymentInstructionsDoc || {};
  return {
    ...pub,
    payeeName: String(p.payeeName ?? 'Muhammad Aryan Aares'),
    payeeAliases: Array.isArray(p.payeeAliases)
      ? p.payeeAliases
      : ['MUHAMMAD ARYAN AARES', 'MUHAMMAD ARYAN A', 'ARYAN AARES'],
    bankName: String(p.bankName ?? pub.bankName ?? 'CIMB'),
    bankAccountNumber: String(p.bankAccountNumber ?? ''),
    bankAccountLast4: String(p.bankAccountLast4 ?? pub.bankAccountLast4 ?? ''),
    duitNowId: String(p.duitNowId ?? ''),
    duitNowQrFileId: p.duitNowQrFileId ?? null,
    duitNowQrMimeType: p.duitNowQrMimeType ?? null,
    hasDuitNowQr: Boolean(p.duitNowQrFileId),
  };
}

let inFlightBootstrap = null;

/**
 * Idempotently ensures `admin_config/access`, public `settings/house`,
 * server-only `settings/payment_instructions`, and at least one initial open billing cycle exist.
 * Also migrates any legacy private payout fields off `settings/house` into `settings/payment_instructions`.
 */
export async function ensureBootstrapped() {
  if (inFlightBootstrap) {
    return inFlightBootstrap;
  }

  inFlightBootstrap = (async () => {
    const now = new Date().toISOString();

    const adminRef = db.collection(COLLECTIONS.ADMIN_CONFIG).doc('access');
    const settingsRef = db.collection(COLLECTIONS.SETTINGS).doc('house');
    const paymentInstrRef = db.collection(COLLECTIONS.SETTINGS).doc('payment_instructions');

    const [adminSnap, settingsSnap, paymentInstrSnap, cyclesSnap] = await Promise.all([
      adminRef.get(),
      settingsRef.get(),
      paymentInstrRef.get(),
      db.collection(COLLECTIONS.CYCLES).limit(1).get(),
    ]);

    const writes = [];

    if (!adminSnap.exists) {
      writes.push(
        adminRef.set({
          adminEmails: [...DEFAULT_ADMIN_EMAILS],
          updatedAt: now,
        }),
      );
    }

    const rawHouse = settingsSnap.exists ? settingsSnap.data() : null;
    let paymentInstructions;

    if (!paymentInstrSnap.exists) {
      const defaults = buildDefaultPaymentInstructions(now);
      paymentInstructions = {
        payeeName: typeof rawHouse?.payeeName === 'string' ? rawHouse.payeeName : defaults.payeeName,
        payeeAliases: Array.isArray(rawHouse?.payeeAliases)
          ? rawHouse.payeeAliases
          : defaults.payeeAliases,
        bankName: typeof rawHouse?.bankName === 'string' ? rawHouse.bankName : defaults.bankName,
        bankAccountNumber:
          typeof rawHouse?.bankAccountNumber === 'string'
            ? rawHouse.bankAccountNumber
            : defaults.bankAccountNumber,
        bankAccountLast4:
          typeof rawHouse?.bankAccountLast4 === 'string'
            ? rawHouse.bankAccountLast4
            : defaults.bankAccountLast4,
        duitNowId: typeof rawHouse?.duitNowId === 'string' ? rawHouse.duitNowId : defaults.duitNowId,
        duitNowQrFileId: rawHouse?.duitNowQrFileId ?? defaults.duitNowQrFileId,
        duitNowQrMimeType: rawHouse?.duitNowQrMimeType ?? defaults.duitNowQrMimeType,
        updatedAt: now,
      };
      writes.push(paymentInstrRef.set(paymentInstructions));
    } else {
      paymentInstructions = paymentInstrSnap.data();
    }

    let house;
    const hasLegacyPrivateFields = Boolean(
      rawHouse &&
        ('payeeName' in rawHouse ||
          'payeeAliases' in rawHouse ||
          'bankAccountNumber' in rawHouse ||
          'duitNowId' in rawHouse ||
          'duitNowQrFileId' in rawHouse ||
          'duitNowQrMimeType' in rawHouse ||
          'whatsappHeader' in rawHouse),
    );

    if (!settingsSnap.exists) {
      house = buildDefaultPublicHouseSettings(now);
      writes.push(settingsRef.set(house));
    } else if (
      hasLegacyPrivateFields ||
      typeof rawHouse?.hasDuitNowQr !== 'boolean' ||
      rawHouse?.houseName === 'House Ledger'
    ) {
      house = toPublicHouseSettings(rawHouse, paymentInstructions);
      writes.push(settingsRef.set(house));
    } else {
      house = toPublicHouseSettings(rawHouse, paymentInstructions);
    }

    if (cyclesSnap.empty) {
      const meta = getInitialCycleMeta(house.dueDayOfMonth ?? 1);
      const cycleRef = db.collection(COLLECTIONS.CYCLES).doc(meta.id);
      writes.push(
        cycleRef.set({
          id: meta.id,
          label: meta.label,
          dueDate: meta.dueDate,
          status: 'open',
          roundingMode: house.defaultRoundingMode || 'smart',
          rolloverAppliedFromCycleId: null,
          notes: '',
          createdAt: now,
          updatedAt: now,
        }),
      );
    }

    if (writes.length > 0) {
      await Promise.all(writes);
    }

    return {
      house,
      paymentInstructions,
      mergedHouse: mergeFullHouseSettings(house, paymentInstructions),
    };
  })().finally(() => {
    inFlightBootstrap = null;
  });

  return inFlightBootstrap;
}

/**
 * Picks the latest open cycle (or newest cycle overall, or current Malaysia YYYY-MM).
 */
export function resolveActiveCycleId(cycles) {
  if (!Array.isArray(cycles) || cycles.length === 0) {
    return getInitialCycleMeta().id;
  }
  const sorted = [...cycles].sort((a, b) => String(b.id).localeCompare(String(a.id)));
  const latestOpen = sorted.find((c) => c.status === 'open');
  return latestOpen ? latestOpen.id : sorted[0].id;
}
