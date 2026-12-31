/**
 * Client-side receipt compression & size validation for free Firestore binary storage.
 *
 * Limits:
 * - Images (PNG/JPG/WebP): resized max 1200px width, WebP q=0.78 (JPEG fallback), re-stepped to <= 650 KB.
 * - PDFs: validated unmodified <= 680 KB with clear user-facing error if oversized.
 */

export const MAX_COMPRESSED_IMAGE_BYTES = 650 * 1024; // 650 KB
export const MAX_PDF_BYTES = 680 * 1024; // 680 KB
export const DEFAULT_MAX_IMAGE_WIDTH = 1200;
export const DEFAULT_MAX_IMAGE_HEIGHT = 2600;
export const DEFAULT_INITIAL_QUALITY = 0.78;

export type ReceiptFileErrorCode =
  | 'UNSUPPORTED_TYPE'
  | 'PDF_TOO_LARGE'
  | 'INVALID_PDF'
  | 'FILE_TOO_LARGE'
  | 'IMAGE_DECODE_FAILED';

export class ReceiptFileError extends Error {
  readonly code: ReceiptFileErrorCode;

  constructor(code: ReceiptFileErrorCode, message: string) {
    super(message);
    this.name = 'ReceiptFileError';
    this.code = code;
  }
}

export interface CompressImageOptions {
  maxWidth?: number;
  maxHeight?: number;
  initialQuality?: number;
  maxBytes?: number;
}

export interface CompressedReceiptFile {
  blob: Blob;
  bytes: Uint8Array;
  base64: string;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  originalSizeBytes: number;
  wasCompressed: boolean;
  width?: number;
  height?: number;
}

export function formatBytesHuman(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Encodes a `Uint8Array` into a standard base64 string (chunked to avoid call-stack limits).
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';

  if (typeof Buffer !== 'undefined' && typeof btoa === 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }

  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let binary = '';
    for (let j = 0; j < slice.length; j += 1) {
      binary += String.fromCharCode(slice[j]);
    }
    parts.push(binary);
  }
  return btoa(parts.join(''));
}

/**
 * Decodes a standard base64 string (with or without `data:...;base64,` prefix) into a `Uint8Array`.
 */
export function base64ToUint8Array(base64: string): Uint8Array {
  const commaIdx = base64.indexOf(',');
  const clean = (commaIdx >= 0 && base64.slice(0, commaIdx).includes('base64')
    ? base64.slice(commaIdx + 1)
    : base64
  ).replace(/\s+/g, '');

  if (!clean) return new Uint8Array(0);

  if (typeof Buffer !== 'undefined' && typeof atob === 'undefined') {
    const buf = Buffer.from(clean, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  const buffer = await blob.arrayBuffer();
  return new Uint8Array(buffer);
}

function replaceExtension(fileName: string, newExt: string): string {
  const cleanExt = newExt.startsWith('.') ? newExt : `.${newExt}`;
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx <= 0) return `${fileName}${cleanExt}`;
  return `${fileName.slice(0, dotIdx)}${cleanExt}`;
}

export function isPdfFile(file: Pick<File, 'type' | 'name'>): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

export function isSupportedImageFile(file: Pick<File, 'type' | 'name'>): boolean {
  if (
    file.type === 'image/png' ||
    file.type === 'image/jpeg' ||
    file.type === 'image/jpg' ||
    file.type === 'image/webp'
  ) {
    return true;
  }
  return /\.(png|jpe?g|webp)$/i.test(file.name);
}

/**
 * Validates a PDF receipt unmodified against the 680 KB Firestore storage cap.
 */
export async function validatePdfForStorage(
  file: File,
  maxBytes = MAX_PDF_BYTES,
): Promise<CompressedReceiptFile> {
  if (file.size === 0) {
    throw new ReceiptFileError('INVALID_PDF', 'The selected PDF file is empty.');
  }

  if (file.size > maxBytes) {
    throw new ReceiptFileError(
      'PDF_TOO_LARGE',
      `PDF file is ${formatBytesHuman(file.size)}, which exceeds the ${formatBytesHuman(maxBytes)} limit. Please upload the original bank e-receipt PDF (usually 50–250 KB) or upload a screenshot instead.`,
    );
  }

  const bytes = await blobToUint8Array(file);
  const header = String.fromCharCode(
    bytes[0] ?? 0,
    bytes[1] ?? 0,
    bytes[2] ?? 0,
    bytes[3] ?? 0,
    bytes[4] ?? 0,
  );
  if (header !== '%PDF-') {
    throw new ReceiptFileError(
      'INVALID_PDF',
      'This file does not appear to be a valid PDF document.',
    );
  }

  return {
    blob: file,
    bytes,
    base64: uint8ArrayToBase64(bytes),
    mimeType: 'application/pdf',
    fileName: file.name || 'receipt.pdf',
    sizeBytes: bytes.byteLength,
    originalSizeBytes: file.size,
    wasCompressed: false,
  };
}

async function decodeImageForCompression(
  blob: Blob,
): Promise<{
  drawable: HTMLImageElement | ImageBitmap;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        drawable: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fallback to HTMLImageElement below.
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () =>
        reject(new ReceiptFileError('IMAGE_DECODE_FAILED', 'Could not decode the selected image.'));
      el.src = url;
    });
    return {
      drawable: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

async function encodeCanvasBestFormat(
  canvas: HTMLCanvasElement,
  quality: number,
): Promise<{ blob: Blob; mimeType: 'image/webp' | 'image/jpeg'; ext: string }> {
  // Try WebP first; browsers lacking WebP canvas export silently return image/png.
  const webpBlob = await canvasToBlob(canvas, 'image/webp', quality);
  if (webpBlob && webpBlob.type === 'image/webp') {
    return { blob: webpBlob, mimeType: 'image/webp', ext: '.webp' };
  }

  const jpegBlob = await canvasToBlob(canvas, 'image/jpeg', quality);
  if (!jpegBlob) {
    throw new ReceiptFileError('IMAGE_DECODE_FAILED', 'Failed to compress image in browser.');
  }
  return { blob: jpegBlob, mimeType: 'image/jpeg', ext: '.jpg' };
}

/**
 * Compresses PNG/JPG/WebP receipt images via canvas to WebP q=0.78 (JPEG fallback)
 * capped at 1200px width, re-stepping quality/dimensions as needed to fit <= 650 KB.
 */
export async function compressImageForStorage(
  file: File,
  options?: CompressImageOptions,
): Promise<CompressedReceiptFile> {
  if (typeof document === 'undefined') {
    throw new Error('compressImageForStorage requires a browser DOM environment');
  }

  const maxWidth = options?.maxWidth ?? DEFAULT_MAX_IMAGE_WIDTH;
  const maxHeight = options?.maxHeight ?? DEFAULT_MAX_IMAGE_HEIGHT;
  const initialQuality = options?.initialQuality ?? DEFAULT_INITIAL_QUALITY;
  const maxBytes = options?.maxBytes ?? MAX_COMPRESSED_IMAGE_BYTES;

  const decoded = await decodeImageForCompression(file);

  try {
    const widthSteps = [maxWidth, Math.min(maxWidth, 1000), Math.min(maxWidth, 850)];
    const qualitySteps = [initialQuality, 0.7, 0.62, 0.54, 0.45, 0.36];

    let bestResult: {
      blob: Blob;
      mimeType: 'image/webp' | 'image/jpeg';
      ext: string;
      width: number;
      height: number;
    } | null = null;

    for (let wIdx = 0; wIdx < widthSteps.length; wIdx += 1) {
      const capW = widthSteps[wIdx];
      const scale = Math.min(1, capW / decoded.width, maxHeight / decoded.height);
      const targetW = Math.max(1, Math.round(decoded.width * scale));
      const targetH = Math.max(1, Math.round(decoded.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new ReceiptFileError('IMAGE_DECODE_FAILED', 'Unable to create 2D canvas context.');
      }

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(decoded.drawable, 0, 0, targetW, targetH);

      // On first width step, try all quality steps; on narrower fallback widths, try moderate/lower qualities.
      const qualitiesToTry = wIdx === 0 ? qualitySteps : [0.68, 0.55, 0.42];
      for (const q of qualitiesToTry) {
        const encoded = await encodeCanvasBestFormat(canvas, q);
        bestResult = { ...encoded, width: targetW, height: targetH };
        if (encoded.blob.size <= maxBytes) {
          const bytes = await blobToUint8Array(encoded.blob);
          return {
            blob: encoded.blob,
            bytes,
            base64: uint8ArrayToBase64(bytes),
            mimeType: encoded.mimeType,
            fileName: replaceExtension(file.name || 'receipt', encoded.ext),
            sizeBytes: bytes.byteLength,
            originalSizeBytes: file.size,
            wasCompressed: true,
            width: targetW,
            height: targetH,
          };
        }
      }
    }

    const finalSize = bestResult ? bestResult.blob.size : file.size;
    throw new ReceiptFileError(
      'FILE_TOO_LARGE',
      `Image is still ${formatBytesHuman(finalSize)} after compression (limit ${formatBytesHuman(maxBytes)}). Please crop out extra background or upload a smaller screenshot.`,
    );
  } finally {
    decoded.cleanup();
  }
}

/**
 * Unified helper: validates & prepares either a PDF (<= 680 KB unmodified)
 * or an image (compressed WebP/JPEG <= 650 KB) for Firestore upload.
 */
export async function prepareReceiptForUpload(
  file: File,
  options?: CompressImageOptions & { maxPdfBytes?: number },
): Promise<CompressedReceiptFile> {
  if (isPdfFile(file)) {
    return validatePdfForStorage(file, options?.maxPdfBytes ?? MAX_PDF_BYTES);
  }

  if (isSupportedImageFile(file)) {
    return compressImageForStorage(file, options);
  }

  throw new ReceiptFileError(
    'UNSUPPORTED_TYPE',
    `Unsupported file format (${file.type || file.name}). Please upload a PNG, JPG, WebP screenshot, or bank PDF receipt.`,
  );
}
