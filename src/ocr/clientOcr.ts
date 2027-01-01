/**
 * Hybrid 100% client-side Malaysian receipt OCR runner:
 * - SHA-256 file hashing via Web Crypto (`crypto.subtle.digest`)
 * - PDF path via `pdfjs-dist` (visual row reconstruction ±4pt y / sorted x; auto-falls back to canvas scale 2.5 + Tesseract if < 40 alphanumeric chars)
 * - Image path via `preprocessImageToCanvas` + lazy singleton `tesseract.js` Web Worker (`eng`, 60s idle auto-termination)
 */

import type { PSM, Worker as TesseractWorker } from 'tesseract.js';
import type { OcrParsedReceipt, OcrSourceKind, OcrVerificationSummary, Sen } from '../../shared/types';
import { isPdfFile } from './compress';
import {
  buildOcrSummaryFromParsed,
  mergeParsedReceipts,
  parseReceiptText,
  type DuplicateCheckRecord,
  type ReceiptParseConfig,
} from './parser';
import { preprocessImageToCanvas, type PreprocessOptions } from './preprocess';

export const DEFAULT_PDF_WORKER_SRC = '/pdf.worker.min.mjs';
export const DEFAULT_MIN_PDF_TEXT_ALNUM = 40;
export const DEFAULT_PDF_RENDER_SCALE = 3.0;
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
  height?: number;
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
 * Reconstructs visual text lines from PDF text items by clustering on `y` with font-height-adaptive
 * tolerance (descending top-to-bottom), sorting each row by `x` ascending, keeping currency tokens
 * (`RM`/`MYR`) attached to their amount, and inserting `' | '` across wide column gaps.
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
      height: item.height && item.height > 0 ? item.height : 10,
    }))
    .filter((item) => item.str.trim().length > 0);

  if (cleanItems.length === 0) return '';

  // PDF origin is bottom-left, so higher y appears higher on the page.
  cleanItems.sort((a, b) => {
    const tol = Math.max(yTolerance, Math.min(10, Math.max(a.height, b.height) * 0.45));
    if (Math.abs(b.y - a.y) > tol) return b.y - a.y;
    return a.x - b.x;
  });

  interface RowBucket {
    anchorY: number;
    maxHeight: number;
    items: Array<{ str: string; x: number; y: number; width: number; height: number }>;
  }

  const rows: RowBucket[] = [];

  for (const item of cleanItems) {
    let matchedRow: RowBucket | null = null;
    let smallestDiff = Infinity;

    for (const row of rows) {
      const tol = Math.max(yTolerance, Math.min(10, Math.max(row.maxHeight, item.height) * 0.45));
      const diff = Math.abs(item.y - row.anchorY);
      if (diff <= tol && diff < smallestDiff) {
        smallestDiff = diff;
        matchedRow = row;
      }
    }

    if (matchedRow) {
      matchedRow.items.push(item);
      if (item.height > matchedRow.maxHeight) matchedRow.maxHeight = item.height;
    } else {
      rows.push({ anchorY: item.y, maxHeight: item.height, items: [item] });
    }
  }

  rows.sort((a, b) => b.anchorY - a.anchorY);

  const outputLines: string[] = [];
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
    let line = '';
    let prevRight: number | null = null;
    let prevHeight = 10;

    for (const item of row.items) {
      const text = item.str.trim();
      if (!text) continue;

      if (prevRight !== null) {
        const gap = item.x - prevRight;
        const refHeight = Math.max(prevHeight, item.height, 8);
        const endsWithCurrency = /(?:^|[\s|])-?(?:R\s*M|MYR)\.?$/i.test(line);
        const startsWithDigit = /^\d/.test(text);

        if (endsWithCurrency && startsWithDigit && gap < refHeight * 4) {
          line += ' ';
        } else if (gap >= Math.max(12, refHeight * 1.2)) {
          line += ' | ';
        } else if (gap > Math.max(1.2, refHeight * 0.12)) {
          line += ' ';
        }
      }
      line += text;
      prevRight = item.width > 0 ? item.x + item.width : item.x + text.length * 4;
      prevHeight = item.height;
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
  psm?: PSM,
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
      const { PSM: TesseractPsm } = await import('tesseract.js');
      await worker.setParameters({
        tessedit_pageseg_mode: psm ?? TesseractPsm.AUTO,
      });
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

function needsSecondaryPass(parsed: OcrParsedReceipt): boolean {
  return (
    parsed.amountSen === null ||
    parsed.payeeMatchStatus === 'NOT_FOUND' ||
    parsed.transactionStatus === 'UNKNOWN' ||
    parsed.transactionDateIso === null
  );
}

async function runMultiPassImageOcr(
  source: File | HTMLCanvasElement,
  config: ReceiptParseConfig,
  options: {
    onProgress?: (update: OcrProgressUpdate) => void;
    preprocessOptions?: PreprocessOptions;
    workerIdleMs: number;
  },
): Promise<{ rawText: string; parsed: OcrParsedReceipt }> {
  const { onProgress, preprocessOptions, workerIdleMs } = options;
  const { PSM: TesseractPsm } = await import('tesseract.js');

  const preprocessed = await preprocessImageToCanvas(source, preprocessOptions);
  const text1 = await recognizeCanvasWithTesseract(
    preprocessed.canvas,
    onProgress,
    workerIdleMs,
    TesseractPsm.AUTO,
  );
  let parsed = parseReceiptText(text1, config);
  let combinedRaw = text1;

  // Pass 2: Sparse-text rescue (recovers isolated hero amounts & labels missed by AUTO layout)
  if (needsSecondaryPass(parsed)) {
    onProgress?.({
      stage: 'recognizing',
      percent: 78,
      message: 'Running deep scan for missing fields...',
    });
    const text2 = await recognizeCanvasWithTesseract(
      preprocessed.canvas,
      undefined,
      workerIdleMs,
      TesseractPsm.SPARSE_TEXT,
    );
    if (text2.trim()) {
      parsed = mergeParsedReceipts(parsed, parseReceiptText(text2, config));
      combinedRaw = `${combinedRaw}\n${text2}`.trim();
    }
  }

  // Pass 3: Uncropped safety net only when auto-crop ran and both amount & payee remained missing.
  if (
    preprocessed.wasCropped &&
    parsed.amountSen === null &&
    parsed.payeeMatchStatus === 'NOT_FOUND'
  ) {
    const uncropped = await preprocessImageToCanvas(source, {
      ...preprocessOptions,
      skipAutoCrop: true,
    });
    const text3 = await recognizeCanvasWithTesseract(
      uncropped.canvas,
      undefined,
      workerIdleMs,
      TesseractPsm.AUTO,
    );
    if (text3.trim()) {
      parsed = mergeParsedReceipts(parsed, parseReceiptText(text3, config));
      combinedRaw = `${combinedRaw}\n${text3}`.trim();
    }
  }

  return { rawText: combinedRaw, parsed };
}

// ============================================================================
// 4. Hybrid PDF Path (`pdfjs-dist` text layer -> completeness gate -> canvas OCR fallback)
// ============================================================================

async function extractPdfReceiptText(
  file: File,
  config: ReceiptParseConfig,
  options: {
    pdfWorkerSrc: string;
    onProgress?: (update: OcrProgressUpdate) => void;
    preprocessOptions?: PreprocessOptions;
    workerIdleMs: number;
  },
): Promise<{ rawText: string; parsed: OcrParsedReceipt; sourceKind: OcrSourceKind }> {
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
          const t2 = Number(item.transform[2] ?? 0);
          const t3 = Number(item.transform[3] ?? 0);
          const fontHeight = Math.hypot(t2, t3) || 10;
          positioned.push({
            str: item.str,
            x: Number(item.transform[4] ?? 0),
            y: Number(item.transform[5] ?? 0),
            width: 'width' in item && typeof item.width === 'number' ? item.width : 0,
            height: fontHeight,
          });
        }
      }

      const reconstructed = reconstructPdfLines(positioned, 4);
      if (reconstructed) pageTexts.push(reconstructed);
    }

    const combinedText = pageTexts.join('\n');
    const alnumCount = combinedText.replace(/[^a-zA-Z0-9]/g, '').length;
    const textParsed = parseReceiptText(combinedText, config);

    const textLayerComplete =
      alnumCount >= DEFAULT_MIN_PDF_TEXT_ALNUM &&
      textParsed.amountSen !== null &&
      (textParsed.payeeMatchStatus !== 'NOT_FOUND' || textParsed.referenceId !== null);

    if (textLayerComplete || typeof document === 'undefined') {
      return { rawText: combinedText, parsed: textParsed, sourceKind: 'pdf_text' };
    }

    // Fallback for scanned / image-embedded / footer-only / broken-font bank PDFs.
    onProgress?.({
      stage: 'rendering_pdf',
      percent: 32,
      message: 'Running visual scan on PDF page...',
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
      message: 'Enhancing PDF receipt clarity...',
    });

    const ocrRes = await runMultiPassImageOcr(renderCanvas, config, {
      onProgress,
      preprocessOptions,
      workerIdleMs,
    });

    const merged = mergeParsedReceipts(textParsed, ocrRes.parsed);
    const usedCanvasOcr =
      (textParsed.amountSen === null && merged.amountSen !== null) ||
      (textParsed.payeeMatchStatus === 'NOT_FOUND' && merged.payeeMatchStatus !== 'NOT_FOUND') ||
      (textParsed.referenceId === null && merged.referenceId !== null) ||
      alnumCount < DEFAULT_MIN_PDF_TEXT_ALNUM;

    return {
      rawText: ocrRes.rawText.trim() || combinedText,
      parsed: merged,
      sourceKind: usedCanvasOcr ? 'pdf_canvas_ocr' : 'pdf_text',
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
 * 2. Extracts text via `pdfjs-dist` (with completeness gate + visual OCR fallback) or multi-pass `tesseract.js`.
 * 3. Builds `OcrVerificationSummary` (strictly assist-only; manual admin confirmation required).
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

  const effectiveConfig: ReceiptParseConfig = {
    ...config,
    expectedDueSen: config.expectedDueSen ?? expectedDueSen,
  };

  onProgress?.({
    stage: 'hashing',
    percent: 10,
    message: 'Checking file fingerprint...',
  });

  const fileSha256 = await computeFileSha256(file);

  let rawText: string;
  let parsed: OcrParsedReceipt;
  let sourceKind: OcrSourceKind;

  if (isPdfFile(file)) {
    const pdfRes = await extractPdfReceiptText(file, effectiveConfig, {
      pdfWorkerSrc,
      onProgress,
      preprocessOptions,
      workerIdleMs,
    });
    rawText = pdfRes.rawText;
    parsed = pdfRes.parsed;
    sourceKind = pdfRes.sourceKind;
  } else {
    onProgress?.({
      stage: 'preprocessing',
      percent: 20,
      message: 'Enhancing screenshot clarity...',
    });

    const imgRes = await runMultiPassImageOcr(file, effectiveConfig, {
      onProgress,
      preprocessOptions,
      workerIdleMs,
    });
    rawText = imgRes.rawText;
    parsed = imgRes.parsed;
    sourceKind = 'image_ocr';
  }

  onProgress?.({
    stage: 'parsing',
    percent: 94,
    message: 'Verifying amount, recipient & reference ID...',
  });

  const summary = buildOcrSummaryFromParsed({
    parsed,
    sourceKind,
    config: effectiveConfig,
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
