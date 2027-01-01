import { describe, expect, it } from 'vitest';
import { buildReceiptNotificationPayload } from '../notifications.js';
import {
  hashQuickUploadKey,
  resolveTenantFromQuickUpload,
  verifyQuickUploadKey,
} from '../quickUpload.js';
import { detectReceiptMimeFromMagicBytes } from '../storage.js';

describe('server/notifications.js — receipt push notification payload builder', () => {
  it('formats exact match with payee matched and deep-link URL', () => {
    const payload = buildReceiptNotificationPayload({
      submission: { id: 'sub123', tenantName: 'Danish' },
      ocrResult: {
        amountSen: 57290,
        amountMatchStatus: 'EXACT_MATCH',
        payeeMatchStatus: 'MATCH',
        transactionStatus: 'SUCCESS',
        duplicateCheck: { isDuplicate: false },
      },
      cycleLabel: 'January 2027',
    });

    expect(payload.title).toBe('New receipt · Danish (January 2027)');
    expect(payload.body).toContain('RM 572.90 · Exact match');
    expect(payload.body).toContain('Payee matched');
    expect(payload.body).toContain('Tap to review.');
    expect(payload.url).toBe('/admin/receipts?submission=sub123');
    expect(payload.tag).toBe('receipt-sub123');
  });

  it('flags partial payments, wrong payee, and duplicate warnings clearly', () => {
    const payload = buildReceiptNotificationPayload({
      submission: { id: 'sub999', tenantName: 'Atie' },
      ocrResult: {
        amountSen: 20000,
        amountMatchStatus: 'PARTIAL',
        payeeMatchStatus: 'MISMATCH',
        transactionStatus: 'FAILED_OR_PENDING',
        duplicateCheck: { isDuplicate: true },
      },
      cycleLabel: 'February 2027',
    });

    expect(payload.title).toBe('New receipt · Atie (February 2027)');
    expect(payload.body).toContain('RM 200.00 · Partial');
    expect(payload.body).toContain('Check recipient');
    expect(payload.body).toContain('Possible duplicate');
  });

  it('handles WhatsApp shortcut pending-OCR uploads without saying unreadable', () => {
    const payload = buildReceiptNotificationPayload({
      submission: { id: 'subwa', tenantName: 'Albar' },
      ocrResult: {
        amountSen: null,
        amountMatchStatus: 'UNREADABLE',
        payeeMatchStatus: 'NOT_FOUND',
        transactionStatus: 'UNKNOWN',
        warnings: ['Uploaded via WhatsApp shortcut — scan will run automatically when opened in Admin Receipts.'],
        duplicateCheck: { isDuplicate: false },
      },
      cycleLabel: 'January 2027',
    });

    expect(payload.body).toContain('Sent from WhatsApp shortcut');
    expect(payload.body).not.toContain('Amount unreadable');
  });
});

describe('server/storage.js — magic-byte MIME detection', () => {
  it('detects JPEG, PNG, WebP, and PDF from magic bytes and rejects invalid data', () => {
    expect(detectReceiptMimeFromMagicBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(
      detectReceiptMimeFromMagicBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe('image/png');
    expect(
      detectReceiptMimeFromMagicBytes(
        Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP')]),
      ),
    ).toBe('image/webp');
    expect(detectReceiptMimeFromMagicBytes(Buffer.from('%PDF-1.7\n'))).toBe('application/pdf');
    expect(detectReceiptMimeFromMagicBytes(Buffer.from('not an image'))).toBeNull();
    expect(detectReceiptMimeFromMagicBytes(Buffer.from([]))).toBeNull();
  });
});

describe('server/quickUpload.js — key verification & housemate resolution', () => {
  it('verifies hashed Quick Upload keys with constant-time comparison', () => {
    const key = 'c2024_superSecretKeyExample123456789';
    const hash = hashQuickUploadKey(key);

    expect(verifyQuickUploadKey(key, hash)).toBe(true);
    expect(verifyQuickUploadKey(`  ${key}  `, hash)).toBe(true);
    expect(verifyQuickUploadKey('c2024_wrongKeyExample123456789', hash)).toBe(false);
    expect(verifyQuickUploadKey('short', hash)).toBe(false);
    expect(verifyQuickUploadKey('', hash)).toBe(false);
    expect(verifyQuickUploadKey(key, '')).toBe(false);
  });

  it('resolves active housemates by exact name, slug, ID, or unique prefix and prefers active over moved_out', () => {
    const tenants = [
      { id: 't1', name: 'Danish', status: 'active' },
      { id: 't2', name: 'Atie', status: 'active' },
      { id: 't3', name: 'Aryan Aares', status: 'active' },
      { id: 't_old', name: 'Danish', status: 'moved_out' },
    ];

    expect(resolveTenantFromQuickUpload(tenants, 'danish')?.id).toBe('t1');
    expect(resolveTenantFromQuickUpload(tenants, 't2')?.name).toBe('Atie');
    expect(resolveTenantFromQuickUpload(tenants, 'aryan-aares')?.id).toBe('t3');
    expect(resolveTenantFromQuickUpload(tenants, 'ati')?.id).toBe('t2');
    expect(resolveTenantFromQuickUpload(tenants, 'Unknown Person')).toBeNull();
    expect(resolveTenantFromQuickUpload(tenants, 'a')).toBeNull(); // ambiguous (Atie & Aryan Aares)
  });
});
