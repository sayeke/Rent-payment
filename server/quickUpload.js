import crypto from 'node:crypto';
import { COLLECTIONS, db } from './firebaseAdmin.js';

const INTEGRATIONS_DOC_ID = 'integrations';

function integrationsRef() {
  return db.collection(COLLECTIONS.ADMIN_CONFIG).doc(INTEGRATIONS_DOC_ID);
}

export function hashQuickUploadKey(rawKey) {
  return crypto.createHash('sha256').update(String(rawKey || ''), 'utf8').digest('hex');
}

export function verifyQuickUploadKey(rawKey, storedHash) {
  if (typeof rawKey !== 'string' || !rawKey.trim() || typeof storedHash !== 'string' || !storedHash) {
    return false;
  }
  const candidate = Buffer.from(hashQuickUploadKey(rawKey.trim()), 'utf8');
  const expected = Buffer.from(storedHash, 'utf8');
  if (candidate.byteLength !== expected.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(candidate, expected);
}

function toPublicQuickUploadConfig(data) {
  const d = data || {};
  return {
    enabled: Boolean(d.quickUploadEnabled),
    hasKey: Boolean(d.quickUploadKeyHash),
    keyPrefix: d.quickUploadKeyPrefix ? String(d.quickUploadKeyPrefix) : null,
    updatedAt: d.updatedAt ? String(d.updatedAt) : null,
    lastUsedAt: d.lastUsedAt ? String(d.lastUsedAt) : null,
  };
}

export async function getQuickUploadConfig() {
  const snap = await integrationsRef().get();
  return toPublicQuickUploadConfig(snap.exists ? snap.data() : null);
}

export async function generateQuickUploadKey() {
  const key = `c2024_${crypto.randomBytes(24).toString('base64url')}`;
  const now = new Date().toISOString();
  const payload = {
    quickUploadEnabled: true,
    quickUploadKeyHash: hashQuickUploadKey(key),
    quickUploadKeyPrefix: key.slice(0, 12),
    createdAt: now,
    updatedAt: now,
  };
  await integrationsRef().set(payload, { merge: true });
  return {
    key,
    config: toPublicQuickUploadConfig(payload),
  };
}

export async function setQuickUploadEnabled(enabled) {
  const ref = integrationsRef();
  const snap = await ref.get();
  const now = new Date().toISOString();
  const nextEnabled = Boolean(enabled);
  const existing = snap.exists ? snap.data() || {} : {};
  await ref.set(
    {
      quickUploadEnabled: nextEnabled,
      updatedAt: now,
    },
    { merge: true },
  );
  return toPublicQuickUploadConfig({
    ...existing,
    quickUploadEnabled: nextEnabled,
    updatedAt: now,
  });
}

function extractRequestKey(req) {
  const headerKey = req.get('x-upload-key');
  if (typeof headerKey === 'string' && headerKey.trim()) {
    return headerKey.trim();
  }
  const authHeader = req.get('authorization');
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  if (typeof req.query?.key === 'string' && req.query.key.trim()) {
    return req.query.key.trim();
  }
  return '';
}

export async function validateQuickUploadRequestKey(req) {
  const rawKey = extractRequestKey(req);
  if (!rawKey) {
    return { ok: false, status: 401, error: 'Missing X-Upload-Key header.' };
  }

  const snap = await integrationsRef().get();
  const data = snap.exists ? snap.data() || {} : {};
  if (!data.quickUploadKeyHash) {
    return {
      ok: false,
      status: 401,
      error: 'Quick upload key has not been generated yet in Admin Settings.',
    };
  }
  if (!data.quickUploadEnabled) {
    return {
      ok: false,
      status: 403,
      error: 'Quick upload is currently disabled in Admin Settings.',
    };
  }
  if (!verifyQuickUploadKey(rawKey, data.quickUploadKeyHash)) {
    return { ok: false, status: 401, error: 'Invalid upload key.' };
  }

  // Best-effort lastUsedAt timestamp update
  integrationsRef()
    .update({ lastUsedAt: new Date().toISOString() })
    .catch(() => {});

  return { ok: true };
}

function slugifyName(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Pure helper resolving a housemate from a shortcut header/query/body value.
 * Prefers active tenants; checks exact ID, slug, exact name (case-insensitive),
 * then unique prefix/substring match.
 */
export function resolveTenantFromQuickUpload(tenants, rawNameOrId) {
  const query = String(rawNameOrId || '').trim();
  if (!query || !Array.isArray(tenants) || tenants.length === 0) {
    return null;
  }

  const lower = query.toLowerCase();
  const slug = slugifyName(query);

  const ordered = [
    ...tenants.filter((t) => t.status === 'active'),
    ...tenants.filter((t) => t.status !== 'active'),
  ];

  const byId = ordered.find((t) => t.id === query);
  if (byId) return byId;

  const bySlug = slug ? ordered.find((t) => slugifyName(t.name) === slug) : null;
  if (bySlug) return bySlug;

  const byExactName = ordered.find((t) => String(t.name || '').trim().toLowerCase() === lower);
  if (byExactName) return byExactName;

  const activeOnly = tenants.filter((t) => t.status === 'active');
  const pool = activeOnly.length > 0 ? activeOnly : tenants;

  const prefixMatches = pool.filter((t) =>
    String(t.name || '').trim().toLowerCase().startsWith(lower),
  );
  if (prefixMatches.length === 1) return prefixMatches[0];

  const substrMatches = pool.filter((t) =>
    String(t.name || '').trim().toLowerCase().includes(lower),
  );
  if (substrMatches.length === 1) return substrMatches[0];

  return null;
}
