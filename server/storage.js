import crypto from 'node:crypto';
import { COLLECTIONS, db } from './firebaseAdmin.js';

export const MAX_FILE_BYTES = 700 * 1024; // 700 KiB hard cap inside 1 MiB Firestore document limit

export const ALLOWED_RECEIPT_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
]);

export const ALLOWED_QR_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export class StorageValidationError extends Error {
  constructor(message, status = 400, code = 'INVALID_FILE') {
    super(message);
    this.name = 'StorageValidationError';
    this.status = status;
    this.code = code;
  }
}

export function sanitizeFileName(rawName, fallback = 'file') {
  const base = String(rawName || fallback)
    .replace(/[/\\?%*:|"<>]/g, '_')
    .replace(/[\r\n\t\0]/g, '')
    .trim();
  if (!base) return fallback;
  return base.slice(0, 160);
}

export function decodeBase64ToBuffer(fileBase64) {
  if (typeof fileBase64 !== 'string' || !fileBase64.trim()) {
    throw new StorageValidationError('File data is empty.');
  }

  const trimmed = fileBase64.trim();
  const commaIdx = trimmed.indexOf(',');
  const payload =
    commaIdx >= 0 && trimmed.slice(0, commaIdx).includes('base64')
      ? trimmed.slice(commaIdx + 1)
      : trimmed;

  const cleaned = payload.replace(/\s+/g, '');
  if (!cleaned || !/^[A-Za-z0-9+/=_-]+$/.test(cleaned)) {
    throw new StorageValidationError('File payload is not valid base64.');
  }

  // Quick pre-decode ceiling check to avoid decoding huge payloads
  const estimatedBytes = Math.ceil((cleaned.length * 3) / 4);
  if (estimatedBytes > MAX_FILE_BYTES + 1024) {
    throw new StorageValidationError(
      'File exceeds the 700 KiB storage limit. Please compress the image or upload a smaller file.',
      413,
      'FILE_TOO_LARGE',
    );
  }

  const buf = Buffer.from(cleaned, 'base64');
  if (buf.byteLength === 0) {
    throw new StorageValidationError('Decoded file is empty.');
  }
  if (buf.byteLength > MAX_FILE_BYTES) {
    throw new StorageValidationError(
      `File is ${Math.ceil(buf.byteLength / 1024)} KiB, which exceeds the 700 KiB limit.`,
      413,
      'FILE_TOO_LARGE',
    );
  }

  return buf;
}

export function validateMagicBytes(buf, mimeType) {
  if (mimeType === 'application/pdf') {
    const header = buf.subarray(0, 5).toString('ascii');
    if (header !== '%PDF-') {
      throw new StorageValidationError('Uploaded file does not have a valid PDF header.');
    }
    return;
  }

  if (mimeType === 'image/png') {
    if (
      buf.byteLength < 8 ||
      buf[0] !== 0x89 ||
      buf[1] !== 0x50 ||
      buf[2] !== 0x4e ||
      buf[3] !== 0x47
    ) {
      throw new StorageValidationError('Uploaded file does not have a valid PNG header.');
    }
    return;
  }

  if (mimeType === 'image/jpeg') {
    if (buf.byteLength < 3 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
      throw new StorageValidationError('Uploaded file does not have a valid JPEG header.');
    }
    return;
  }

  if (mimeType === 'image/webp') {
    const riff = buf.subarray(0, 4).toString('ascii');
    const webp = buf.subarray(8, 12).toString('ascii');
    if (buf.byteLength < 12 || riff !== 'RIFF' || webp !== 'WEBP') {
      throw new StorageValidationError('Uploaded file does not have a valid WebP header.');
    }
  }
}

export function detectReceiptMimeFromMagicBytes(buf) {
  if (!buf || buf.byteLength < 4) return null;
  if (buf.byteLength >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  if (
    buf.byteLength >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'image/png';
  }
  if (buf.byteLength >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.byteLength >= 12) {
    const riff = buf.subarray(0, 4).toString('ascii');
    const webp = buf.subarray(8, 12).toString('ascii');
    if (riff === 'RIFF' && webp === 'WEBP') {
      return 'image/webp';
    }
  }
  return null;
}

export function computeSha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Validates and persists a binary receipt/bill/QR blob in `receipt_files` as native Firestore bytesValue.
 * (`firebase-admin/firestore` serializes `Buffer`/`Uint8Array` directly to Firestore `bytesValue`, NOT base64.)
 * Never returns the binary `data` field in its metadata response.
 */
export async function saveBinaryFile({
  kind,
  fileName,
  mimeType,
  fileBase64,
  fileBuffer,
  tenantId = null,
  cycleId = null,
  allowedMimes = ALLOWED_RECEIPT_MIMES,
}) {
  const normalizedMime =
    mimeType === 'image/jpg' ? 'image/jpeg' : String(mimeType || '').trim().toLowerCase();

  if (!allowedMimes.has(normalizedMime)) {
    throw new StorageValidationError(
      `Unsupported file type "${mimeType}". Allowed formats: ${Array.from(allowedMimes).join(', ')}.`,
      400,
      'UNSUPPORTED_MIME',
    );
  }

  let buf;
  if (Buffer.isBuffer(fileBuffer)) {
    if (fileBuffer.byteLength === 0) {
      throw new StorageValidationError('Uploaded file is empty.');
    }
    if (fileBuffer.byteLength > MAX_FILE_BYTES) {
      throw new StorageValidationError(
        `File is ${Math.ceil(fileBuffer.byteLength / 1024)} KiB, which exceeds the 700 KiB limit. If uploading from iPhone Shortcut, make sure the Resize + Convert to JPEG step is enabled.`,
        413,
        'FILE_TOO_LARGE',
      );
    }
    buf = fileBuffer;
  } else {
    buf = decodeBase64ToBuffer(fileBase64);
  }

  validateMagicBytes(buf, normalizedMime);

  const sha256 = computeSha256Hex(buf);
  const safeName = sanitizeFileName(fileName, kind === 'duitnow_qr' ? 'duitnow-qr' : 'receipt');
  const now = new Date().toISOString();
  const docRef = db.collection(COLLECTIONS.RECEIPT_FILES).doc();

  const docPayload = {
    id: docRef.id,
    kind,
    tenantId: tenantId ?? null,
    cycleId: cycleId ?? null,
    fileName: safeName,
    mimeType: normalizedMime,
    sizeBytes: buf.byteLength,
    sha256,
    data: buf,
    createdAt: now,
  };

  await docRef.set(docPayload);

  return {
    id: docRef.id,
    kind,
    tenantId: tenantId ?? null,
    cycleId: cycleId ?? null,
    fileName: safeName,
    mimeType: normalizedMime,
    sizeBytes: buf.byteLength,
    sha256,
    createdAt: now,
  };
}

export async function readBinaryFile(fileId) {
  if (typeof fileId !== 'string' || !fileId.trim() || fileId.includes('/')) {
    return null;
  }

  const snap = await db.collection(COLLECTIONS.RECEIPT_FILES).doc(fileId.trim()).get();
  if (!snap.exists) return null;

  const data = snap.data();
  if (!data || !data.data) return null;

  let buffer;
  if (typeof data.data.toUint8Array === 'function') {
    buffer = Buffer.from(data.data.toUint8Array());
  } else if (Buffer.isBuffer(data.data)) {
    buffer = data.data;
  } else if (data.data instanceof Uint8Array) {
    buffer = Buffer.from(data.data);
  } else {
    return null;
  }

  return {
    id: snap.id,
    kind: data.kind,
    tenantId: data.tenantId ?? null,
    cycleId: data.cycleId ?? null,
    fileName: sanitizeFileName(data.fileName, 'file'),
    mimeType: String(data.mimeType || 'application/octet-stream'),
    sizeBytes: Number(data.sizeBytes ?? buffer.byteLength),
    sha256: String(data.sha256 || ''),
    createdAt: String(data.createdAt || ''),
    buffer,
  };
}

export async function deleteBinaryFileIfExists(fileId) {
  if (typeof fileId !== 'string' || !fileId.trim() || fileId.includes('/')) {
    return;
  }
  try {
    await db.collection(COLLECTIONS.RECEIPT_FILES).doc(fileId.trim()).delete();
  } catch {
    // Ignore missing document errors during cleanup
  }
}
