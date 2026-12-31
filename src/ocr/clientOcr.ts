/**
 * Hybrid 100% client-side Malaysian receipt OCR runner:
 * - SHA-256 file hashing via Web Crypto (`crypto.subtle.digest`)
 * - PDF path via `pdfjs-dist` (visual row reconstruction ±4pt y / sorted x; auto-falls back to canvas scale 2.5 + Tesseract if < 40 alphanumeric chars)
 * - Image path via `preprocessImageToCanvas` + lazy singleton `tesseract.js` Web Worker (`eng`, 60s idle auto-termination)
 */

import type { Worker as TesseractWorker } from 'tesseract.js';
import type { OcrSourceKind, OcrVerificationSummary, Sen } from '../../shared/types';
import { isPdfFile } from './compress';
import {
  buildOcrSummary,
  type DuplicateCheckRecord,
  type ReceiptParseConfig,
} from './parser';
import { preprocessImageToCanvas, type PreprocessOptions } from './preprocess';

export const DEFAULT_PDF_WORKER_SRC = '/pdf.worker.min.mjs';
export const DEFAULT_MIN_PDF_TEXT_ALNUM = 40;
export const DEFAULT_PDF_RENDER_SCALE = 2.5;
export const DEFAULT_WORKER_IDLE_MS = 60_000;

export type OcrProgressStage =
  | 'hashing'
  | 'extracting_pdf'
  | 'rendering_pdf'
  | 'preprocessing'
  | 'loading_ocr'
  | 'recognizing'
  | 'parsing'
  | 'done';

export interface OcrProgressUpdate {
  stage: OcrProgressStage;
  /** Progress percentage from 0 to 100. */
  percent: number;
  message: string;
}

export interface ClientOcrOptions {
  /** Expected amount due in sen for verification summary comparison. */
  expectedDueSen: Sen;
  /** Existing non-rejected submissions used for duplicate SHA-256 / Reference ID detection. */
  existingSubmissions?: readonly DuplicateCheckRecord[];
  excludeSubmissionId?: string;
  /** Same-origin URL for `pdfjs-dist` worker. Defaults to `'/pdf.worker.min.mjs'`. */
  pdfWorkerSrc?: string;
  /** Optional progress callback for UI scan indicator. */
  onProgress?: (update: OcrProgressUpdate) => void;
  /** Optional preprocessing overrides for image / scanned PDF paths. */
  preprocessOptions?: PreprocessOptions;
  /** Idle timeout before terminating singleton Tesseract worker. Defaults to 60s. */
  workerIdleMs?: number;
}

export interface ClientOcrRunResult {
  fileSha256: string;
  rawText: string;
  sourceKind: OcrSourceKind;
  summary: OcrVerificationSummary;
  durationMs: number;
}

export interface PdfPositionedTextItem {
  str: string;
  x: number;
  y: number;
  width?: number;
}

// ============================================================================
// 1. SHA-256 File Hash Helper
// ============================================================================

/**
 * Computes lowercase hex SHA-256 digest of a raw receipt file/buffer using Web Crypto.
 */
export async function computeFileSha256(
  input: Blob | ArrayBuffer | Uint8Array,
): Promise<string> {
  if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
    throw new Error('Web Crypto API (crypto.subtle) is unavailable in this environment');
  }

  let buffer: ArrayBuffer;
  if (input instanceof ArrayBuffer) {
    buffer = input;
  } else if (input instanceof Uint8Array) {
    // Copy into a guaranteed plain ArrayBuffer to satisfy strict BufferSource typing.
    const copy = new Uint8Array(input.byteLength);
    copy.set(input);
    buffer = copy.buffer;
  } else {
    buffer = await input.arrayBuffer();
  }

  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

// ============================================================================
// 2. PDF Visual Row Reconstruction (Pure Helper)
// ============================================================================

/**
 * Reconstructs visual text lines from PDF text items by clustering on `y` within `±yTolerance` pt
 * (descending top-to-bottom), sorting each row by `x` ascending, and inserting `' | '` across wide column gaps.
 */
export function reconstructPdfLines(
  items: readonly PdfPositionedTextItem[],
  yTolerance = 4,
): string {
  const cleanItems = items
    .map((item) => ({
      str: item.str,
      x: item.x,
      y: item.y,
      width: item.width ?? 0,
    }))
    .filter((item) => item.str.trim().length > 0);

  if (cleanItems.length === 0) return '';

  // PDF origin is bottom-left, so higher y appears higher on the page.
  cleanItems.sort((a, b) => {
    if (Math.abs(b.y - a.y) > yTolerance) return b.y - a.y;
    return a.x - b.x;
  });

  interface RowBucket {
    anchorY: number;
    items: Array<{ str: string; x: number; y: number; width: number }>;
  }

  const rows: RowBucket[] = [];

  for (const item of cleanItems) {
    let matchedRow: RowBucket | null = null;
    let smallestDiff = Infinity;

    for (const row of rows) {
      const diff = Math.abs(item.y - row.anchorY);
      if (diff <= yTolerance && diff < smallestDiff) {
        smallestDiff = diff;
        matchedRow = row;
      }
    }

    if (matchedRow) {
      matchedRow.items.push(item);
    } else {
      rows.push({ anchorY: item.y, items: [item] });
    }
  }

  rows.sort((a, b) => b.anchorY - a.anchorY);

  const outputLines: string[] = [];
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
    let line = '';
    let prevRight: number | null = null;

    for (const item of row.items) {
      const text = item.str.trim();
      if (!text) continue;

      if (prevRight !== null) {
        const gap = item.x - prevRight;
        if (gap >= 12) {
          line += ' | ';
        } else if (gap >= 1.5 || !line.endsWith(' ')) {
          line += ' ';
        }
      }
      line += text;
      prevRight = item.width > 0 ? item.x + item.width : item.x + text.length * 4;
    }

    const trimmed = line.trim();
    if (trimmed) outputLines.push(trimmed);
  }

  return outputLines.join('\n');
}

// ============================================================================
// 3. Lazy Singleton Tesseract Web Worker (Idle Auto-Cleanup)
// ============================================================================

let sharedWorkerPromise: Promise<TesseractWorker> | null = null;
let idleCleanupTimer: ReturnType<typeof setTimeout> | null = null;
let workerQueue: Promise<unknown> = Promise.resolve();
let activeProgressHandler: ((update: OcrProgressUpdate) => void) | null = null;

function clearIdleTimer(): void {
  if (idleCleanupTimer !== null) {
    clearTimeout(idleCleanupTimer);
    idleCleanupTimer = null;
  }
}

function scheduleIdleCleanup(idleMs: number): void {
  clearIdleTimer();
  if (idleMs <= 0) return;
  idleCleanupTimer = setTimeout(() => {
    void terminateOcrWorker();
  }, idleMs);
}

async function getOrCreateTesseractWorker(): Promise<TesseractWorker> {
  clearIdleTimer();

  if (!sharedWorkerPromise) {
    sharedWorkerPromise = (async () => {
      const { createWorker } = await import('tesseract.js');
      const worker = await createWorker('eng', undefined, {
        logger: (msg: { status?: string; progress?: number }) => {
          if (!activeProgressHandler) return;
          const pct = typeof msg.progress === 'number' ? Math.max(0, Math.min(1, msg.progress)) : 0;
          if (msg.status === 'recognizing text') {
            activeProgressHandler({
              stage: 'recognizing',
              percent: Math.round(45 + pct * 45),
              message: `Reading receipt text (${Math.round(pct * 100)}%)...`,
            });
          } else if (msg.status) {
            activeProgressHandler({
              stage: 'loading_ocr',
              percent: Math.round(20 + pct * 25),
              message: 'Preparing offline OCR engine...',
            });
          }
        },
      });
      return worker;
    })().catch((err) => {
      sharedWorkerPromise = null;
      throw err;
    });
  }

  return sharedWorkerPromise;
}

/**
 * Terminates the lazy singleton Tesseract worker immediately to release browser RAM
 * (recommended when closing the upload modal).
 */
export async function terminateOcrWorker(): Promise<void> {
  clearIdleTimer();
  const existing = sharedWorkerPromise;
  sharedWorkerPromise = null;
  if (!existing) return;

  try {
    const worker = await existing;
    await worker.terminate();
  } catch {
    // Ignore errors during best-effort teardown.
  }
}

/**
 * Runs Tesseract OCR on a preprocessed canvas using the serialized singleton worker.
 */
export function recognizeCanvasWithTesseract(
  canvas: HTMLCanvasElement,
  onProgress?: (update: OcrProgressUpdate) => void,
  workerIdleMs = DEFAULT_WORKER_IDLE_MS,
): Promise<string> {
  const run = async (): Promise<string> => {
    activeProgressHandler = onProgress ?? null;
    try {
      onProgress?.({
        stage: 'loading_ocr',
        percent: 25,
        message: 'Starting offline OCR engine...',
      });
      const worker = await getOrCreateTesseractWorker();
      const result = await worker.recognize(canvas);
      return result.data.text ?? '';
    } finally {
      activeProgressHandler = null;
      scheduleIdleCleanup(workerIdleMs);
    }
  };

  // Serialize work through a single promise chain so mobile Safari never runs concurrent workers.
  const next = workerQueue.then(run, run);
  workerQueue = next.catch(() => undefined);
  return next;
}

// ============================================================================
// 4. Hybrid PDF Path (`pdfjs-dist` text layer -> scanned canvas OCR fallback)
// ============================================================================

async function extractPdfReceiptText(
  file: File,
  options: {
    pdfWorkerSrc: string;
    onProgress?: (update: OcrProgressUpdate) => void;
    preprocessOptions?: PreprocessOptions;
    workerIdleMs: number;
  },
): Promise<{ rawText: string; sourceKind: OcrSourceKind }> {
  const { pdfWorkerSrc, onProgress, preprocessOptions, workerIdleMs } = options;

  onProgress?.({
    stage: 'extracting_pdf',
    percent: 20,
    message: 'Reading bank PDF text layer...',
  });

  const pdfjs = await import('pdfjs-dist');
  if (pdfjs.GlobalWorkerOptions.workerSrc !== pdfWorkerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerSrc;
  }

  const rawBytes = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data: rawBytes });
  const pdf = await loadingTask.promise;

  try {
    const pageLimit = Math.min(pdf.numPages, 2);
    const pageTexts: string[] = [];

    for (let pageNum = 1; pageNum <= pageLimit; pageNum += 1) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const positioned: PdfPositionedTextItem[] = [];

      for (const item of textContent.items) {
        if ('str' in item && typeof item.str === 'string' && Array.isArray(item.transform)) {
          positioned.push({
            str: item.str,
            x: Number(item.transform[4] ?? 0),
            y: Number(item.transform[5] ?? 0),
            width: 'width' in item && typeof item.width === 'number' ? item.width : 0,
          });
        }
      }

      const reconstructed = reconstructPdfLines(positioned, 4);
      if (reconstructed) pageTexts.push(reconstructed);
    }

    const combinedText = pageTexts.join('\n');
    const alnumCount = combinedText.replace(/[^a-zA-Z0-9]/g, '').length;

    if (alnumCount >= DEFAULT_MIN_PDF_TEXT_ALNUM) {
      return { rawText: combinedText, sourceKind: 'pdf_text' };
    }

    // Scanned / image-only PDF fallback: render page 1 at 2.5x scale and run canvas OCR.
    if (typeof document === 'undefined') {
      return { rawText: combinedText, sourceKind: 'pdf_text' };
    }

    onProgress?.({
      stage: 'rendering_pdf',
      percent: 32,
      message: 'Scanned PDF detected — rendering for OCR...',
    });

    const firstPage = await pdf.getPage(1);
    const viewport = firstPage.getViewport({ scale: DEFAULT_PDF_RENDER_SCALE });
    const renderCanvas = document.createElement('canvas');
    renderCanvas.width = Math.max(1, Math.round(viewport.width));
    renderCanvas.height = Math.max(1, Math.round(viewport.height));

    const ctx = renderCanvas.getContext('2d');
    if (!ctx) {
      throw new Error('Unable to acquire 2D canvas context for scanned PDF rendering');
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, renderCanvas.width, renderCanvas.height);

    await firstPage.render({
      canvas: renderCanvas,
      canvasContext: ctx,
      viewport,
    }).promise;

    onProgress?.({
      stage: 'preprocessing',
      percent: 40,
      message: 'Enhancing scanned receipt contrast...',
    });

    const preprocessed = await preprocessImageToCanvas(renderCanvas, preprocessOptions);
    const ocrText = await recognizeCanvasWithTesseract(
      preprocessed.canvas,
      onProgress,
      workerIdleMs,
    );

    return {
      rawText: ocrText.trim() || combinedText,
      sourceKind: 'pdf_canvas_ocr',
    };
  } finally {
    await pdf.cleanup();
    await loadingTask.destroy();
  }
}

// ============================================================================
// 5. Unified Client OCR Pipeline Entry Point
// ============================================================================

/**
 * Runs the complete client-side receipt scanning pipeline on a PNG/JPG/WebP or PDF receipt:
 * 1. Computes SHA-256 of the raw file for duplicate detection.
 * 2. Extracts text via `pdfjs-dist` (with scanned-PDF fallback) or preprocessed `tesseract.js`.
 * 3. Parses MYR amount, payee, bank, transaction status, Ref ID, and date into `OcrVerificationSummary`.
 */
export async function runClientReceiptOcr(
  file: File,
  config: ReceiptParseConfig,
  options: ClientOcrOptions,
): Promise<ClientOcrRunResult> {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const {
    expectedDueSen,
    existingSubmissions = [],
    excludeSubmissionId,
    pdfWorkerSrc = DEFAULT_PDF_WORKER_SRC,
    onProgress,
    preprocessOptions,
    workerIdleMs = DEFAULT_WORKER_IDLE_MS,
  } = options;

  onProgress?.({
    stage: 'hashing',
    percent: 10,
    message: 'Checking file fingerprint...',
  });

  const fileSha256 = await computeFileSha256(file);

  let rawText: string;
  let sourceKind: OcrSourceKind;

  if (isPdfFile(file)) {
    const pdfRes = await extractPdfReceiptText(file, {
      pdfWorkerSrc,
      onProgress,
      preprocessOptions,
      workerIdleMs,
    });
    rawText = pdfRes.rawText;
    sourceKind = pdfRes.sourceKind;
  } else {
    onProgress?.({
      stage: 'preprocessing',
      percent: 20,
      message: 'Enhancing screenshot clarity...',
    });

    const preprocessed = await preprocessImageToCanvas(file, preprocessOptions);
    rawText = await recognizeCanvasWithTesseract(preprocessed.canvas, onProgress, workerIdleMs);
    sourceKind = 'image_ocr';
  }

  onProgress?.({
    stage: 'parsing',
    percent: 94,
    message: 'Verifying amount, recipient & reference ID...',
  });

  const summary = buildOcrSummary({
    rawText,
    sourceKind,
    config,
    expectedDueSen,
    fileSha256,
    existingSubmissions,
    excludeSubmissionId,
  });

  const finishedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

  onProgress?.({
    stage: 'done',
    percent: 100,
    message: 'Receipt scan complete',
  });

  return {
    fileSha256,
    rawText,
    sourceKind,
    summary,
    durationMs: Math.max(0, Math.round(finishedAt - startedAt)),
  };
}
