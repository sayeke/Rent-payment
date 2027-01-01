import crypto from 'node:crypto';
import * as webpush from 'web-push';
import { formatRm } from './domain.js';
import { COLLECTIONS, db } from './firebaseAdmin.js';

const NOTIFICATIONS_DOC_ID = 'notifications';
const VAPID_SUBJECT = 'mailto:aryanaares2005@gmail.com';
const MAX_DEVICES = 10;

function notificationsRef() {
  return db.collection(COLLECTIONS.ADMIN_CONFIG).doc(NOTIFICATIONS_DOC_ID);
}

export function hashEndpoint(endpoint) {
  return crypto.createHash('sha256').update(String(endpoint || '')).digest('hex').slice(0, 24);
}

function safeEndpointHost(endpoint) {
  try {
    return new URL(endpoint).host;
  } catch {
    return '';
  }
}

function toPublicConfig(doc) {
  const subs = Array.isArray(doc?.subscriptions) ? doc.subscriptions : [];
  return {
    enabled: doc?.enabled !== false,
    vapidPublicKey: String(doc?.vapidPublicKey || ''),
    devices: subs.map((s) => ({
      id: String(s.id || ''),
      label: String(s.label || 'Admin device'),
      endpointHost: String(s.endpointHost || safeEndpointHost(s.endpoint)),
      createdAt: String(s.createdAt || ''),
      lastNotifiedAt: s.lastNotifiedAt ? String(s.lastNotifiedAt) : null,
    })),
  };
}

/**
 * Ensures `admin_config/notifications` exists with a generated VAPID keypair.
 * Server-only document (blocked from client SDK by firestore.rules).
 */
export async function ensureNotificationsDoc() {
  const ref = notificationsRef();
  const snap = await ref.get();
  if (snap.exists) {
    const data = snap.data() || {};
    if (data.vapidPublicKey && data.vapidPrivateKey) {
      return {
        enabled: data.enabled !== false,
        vapidPublicKey: String(data.vapidPublicKey),
        vapidPrivateKey: String(data.vapidPrivateKey),
        vapidSubject: String(data.vapidSubject || VAPID_SUBJECT),
        subscriptions: Array.isArray(data.subscriptions) ? data.subscriptions : [],
        updatedAt: String(data.updatedAt || ''),
      };
    }
  }

  const keys = webpush.generateVAPIDKeys();
  const now = new Date().toISOString();
  const initial = {
    enabled: true,
    vapidPublicKey: keys.publicKey,
    vapidPrivateKey: keys.privateKey,
    vapidSubject: VAPID_SUBJECT,
    subscriptions: Array.isArray(snap.data()?.subscriptions) ? snap.data().subscriptions : [],
    updatedAt: now,
  };
  await ref.set(initial, { merge: true });
  return initial;
}

export async function getPublicPushConfig() {
  const doc = await ensureNotificationsDoc();
  return toPublicConfig(doc);
}

export async function savePushSubscription({ subscription, label }) {
  const endpoint = typeof subscription?.endpoint === 'string' ? subscription.endpoint.trim() : '';
  const p256dh = typeof subscription?.keys?.p256dh === 'string' ? subscription.keys.p256dh.trim() : '';
  const auth = typeof subscription?.keys?.auth === 'string' ? subscription.keys.auth.trim() : '';

  if (!endpoint.startsWith('https://')) {
    const err = new Error('Push subscription endpoint must use HTTPS.');
    err.status = 400;
    throw err;
  }
  if (!p256dh || !auth) {
    const err = new Error('Push subscription keys are missing.');
    err.status = 400;
    throw err;
  }

  const doc = await ensureNotificationsDoc();
  const id = hashEndpoint(endpoint);
  const now = new Date().toISOString();
  const cleanLabel = String(label || 'Admin device').trim().slice(0, 80) || 'Admin device';

  const existing = doc.subscriptions.find((s) => s.id === id);
  const nextEntry = {
    id,
    label: cleanLabel,
    endpoint,
    endpointHost: safeEndpointHost(endpoint),
    keys: { p256dh, auth },
    createdAt: existing?.createdAt || now,
    lastNotifiedAt: existing?.lastNotifiedAt || null,
  };

  const filtered = doc.subscriptions.filter((s) => s.id !== id);
  const nextSubs = [nextEntry, ...filtered].slice(0, MAX_DEVICES);

  await notificationsRef().update({
    enabled: true,
    subscriptions: nextSubs,
    updatedAt: now,
  });

  return {
    ...toPublicConfig({ ...doc, enabled: true, subscriptions: nextSubs }),
    deviceId: id,
  };
}

export async function removePushSubscription(deviceIdOrEndpoint) {
  const raw = String(deviceIdOrEndpoint || '').trim();
  if (!raw) {
    const err = new Error('Device ID is required.');
    err.status = 400;
    throw err;
  }

  const doc = await ensureNotificationsDoc();
  const hashed = raw.startsWith('https://') ? hashEndpoint(raw) : raw;
  const nextSubs = doc.subscriptions.filter((s) => s.id !== hashed && s.endpoint !== raw);

  if (nextSubs.length !== doc.subscriptions.length) {
    await notificationsRef().update({
      subscriptions: nextSubs,
      updatedAt: new Date().toISOString(),
    });
  }

  return toPublicConfig({ ...doc, subscriptions: nextSubs });
}

export async function setPushEnabled(enabled) {
  const doc = await ensureNotificationsDoc();
  const nextEnabled = Boolean(enabled);
  await notificationsRef().update({
    enabled: nextEnabled,
    updatedAt: new Date().toISOString(),
  });
  return toPublicConfig({ ...doc, enabled: nextEnabled });
}

/**
 * Pure helper to build a concise, actionable push notification payload for a receipt upload.
 */
export function buildReceiptNotificationPayload({ submission, ocrResult, cycleLabel }) {
  const tenantName = String(submission?.tenantName || 'A housemate').trim();
  const monthSuffix = cycleLabel ? ` (${cycleLabel})` : '';
  const title = `New receipt · ${tenantName}${monthSuffix}`;

  const parts = [];
  const amountSen =
    ocrResult && typeof ocrResult.amountSen === 'number' && Number.isFinite(ocrResult.amountSen)
      ? ocrResult.amountSen
      : null;

  if (amountSen !== null) {
    const matchStatus = ocrResult?.amountMatchStatus;
    const matchText =
      matchStatus === 'EXACT_MATCH'
        ? 'Exact match'
        : matchStatus === 'PARTIAL'
          ? 'Partial'
          : matchStatus === 'OVERPAY'
            ? 'Overpay'
            : 'Detected';
    parts.push(`${formatRm(amountSen)} · ${matchText}`);
  } else if (ocrResult?.warnings?.some((w) => /shortcut/i.test(w))) {
    parts.push('Sent from WhatsApp shortcut');
  } else {
    parts.push('Amount unreadable');
  }

  if (ocrResult?.payeeMatchStatus === 'MATCH') {
    parts.push('Payee matched');
  } else if (ocrResult?.payeeMatchStatus === 'MISMATCH') {
    parts.push('Check recipient');
  }

  if (ocrResult?.duplicateCheck?.isDuplicate) {
    parts.push('Possible duplicate');
  } else if (ocrResult?.transactionStatus === 'FAILED_OR_PENDING') {
    parts.push('Pending/failed status');
  }

  parts.push('Tap to review.');

  const submissionId = String(submission?.id || '').trim();
  return {
    title,
    body: parts.join(' · '),
    url: submissionId
      ? `/admin/receipts?submission=${encodeURIComponent(submissionId)}`
      : '/admin/receipts',
    tag: submissionId ? `receipt-${submissionId}` : 'c2024-receipt',
  };
}

function sendOneWithTimeout(sub, bodyString, timeoutMs) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('Push delivery timed out.');
      err.code = 'TIMEOUT';
      reject(err);
    }, timeoutMs);
  });

  return Promise.race([
    webpush.sendNotification(
      {
        endpoint: sub.endpoint,
        keys: sub.keys,
      },
      bodyString,
      {
        TTL: 86400,
        urgency: 'high',
      },
    ),
    timeoutPromise,
  ]).finally(() => clearTimeout(timer));
}

export async function sendAdminPushNotification(payload, { timeoutMs = 3000, ignoreDisabled = false } = {}) {
  const doc = await ensureNotificationsDoc();
  if (!ignoreDisabled && !doc.enabled) {
    return { sent: 0, failed: 0, removed: 0, errors: [] };
  }
  if (!doc.subscriptions.length) {
    return { sent: 0, failed: 0, removed: 0, errors: [] };
  }

  webpush.setVapidDetails(doc.vapidSubject || VAPID_SUBJECT, doc.vapidPublicKey, doc.vapidPrivateKey);

  const bodyString = JSON.stringify({
    title: String(payload?.title || 'C-20-24 · New Receipt'),
    body: String(payload?.body || 'Tap to review.'),
    url: String(payload?.url || '/admin/receipts'),
    tag: String(payload?.tag || 'c2024-receipt'),
  });

  const results = await Promise.allSettled(
    doc.subscriptions.map((sub) => sendOneWithTimeout(sub, bodyString, timeoutMs)),
  );

  const now = new Date().toISOString();
  const expiredIds = new Set();
  const deliveredIds = new Set();
  const errors = [];
  let sent = 0;
  let failed = 0;

  results.forEach((result, idx) => {
    const sub = doc.subscriptions[idx];
    if (result.status === 'fulfilled') {
      sent += 1;
      deliveredIds.add(sub.id);
    } else {
      failed += 1;
      const err = result.reason;
      const statusCode = err?.statusCode;
      if (statusCode === 404 || statusCode === 410) {
        expiredIds.add(sub.id);
      } else {
        errors.push(
          `${sub.label}: ${err?.message || (statusCode ? `HTTP ${statusCode}` : 'Delivery failed')}`,
        );
      }
    }
  });

  if (expiredIds.size > 0 || deliveredIds.size > 0) {
    const nextSubs = doc.subscriptions
      .filter((s) => !expiredIds.has(s.id))
      .map((s) => (deliveredIds.has(s.id) ? { ...s, lastNotifiedAt: now } : s));
    await notificationsRef().update({
      subscriptions: nextSubs,
      updatedAt: now,
    });
  }

  return {
    sent,
    failed,
    removed: expiredIds.size,
    errors,
  };
}

export async function sendTestPushNotification() {
  const doc = await ensureNotificationsDoc();
  if (!doc.subscriptions.length) {
    const err = new Error('No device is enabled for notifications yet. Tap "Enable on this device" first.');
    err.status = 400;
    throw err;
  }
  return sendAdminPushNotification(
    {
      title: 'C-20-24 · Test Notification',
      body: 'Notifications are working. You will be alerted whenever a housemate uploads a receipt.',
      url: '/admin/receipts',
      tag: 'c2024-test',
    },
    { timeoutMs: 5000, ignoreDisabled: true },
  );
}
