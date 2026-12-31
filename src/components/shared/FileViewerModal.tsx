import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { fetchProtectedFileBlobUrl } from '../../lib/api';
import { ModalSheet } from './ModalSheet';

const PDF_WORKER_SRC = '/pdf.worker.min.mjs';
const ZOOM_LEVELS = [1, 1.5, 2] as const;
type ZoomLevel = (typeof ZOOM_LEVELS)[number];

interface PdfDocumentHandle {
  numPages: number;
  getPage: (pageNum: number) => Promise<PdfPageHandle>;
  cleanup: () => Promise<void>;
}

interface PdfPageHandle {
  getViewport: (params: { scale: number }) => { width: number; height: number };
  render: (params: {
    canvas: HTMLCanvasElement;
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number };
  }) => { promise: Promise<void>; cancel: () => void };
}

interface PdfLoadingTaskHandle {
  promise: Promise<PdfDocumentHandle>;
  destroy: () => Promise<void>;
}

export interface FilePreviewPaneProps {
  fileId: string;
  fileName?: string | null;
  mimeType?: string | null;
  asAdmin?: boolean;
  tenantToken?: string | null;
  compact?: boolean;
}

export interface FileViewerModalProps {
  open: boolean;
  onClose: () => void;
  fileId: string | null;
  fileName?: string | null;
  mimeType?: string | null;
  asAdmin?: boolean;
  tenantToken?: string | null;
}

function inferMimeType(
  fetchedMime?: string | null,
  propMime?: string | null,
  fileName?: string | null,
): string {
  const candidate = (fetchedMime || propMime || '').trim().toLowerCase();
  if (candidate && candidate !== 'application/octet-stream') {
    return candidate;
  }
  const lower = (fileName || '').toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return candidate || 'application/octet-stream';
}

function sanitizeDownloadName(fileName?: string | null, mimeType?: string): string {
  const trimmed = (fileName || '').trim();
  if (trimmed) return trimmed;
  if (mimeType === 'application/pdf') return 'document.pdf';
  if (mimeType === 'image/png') return 'receipt.png';
  if (mimeType === 'image/webp') return 'receipt.webp';
  if (mimeType === 'image/jpeg') return 'receipt.jpg';
  return 'document';
}

export function FilePreviewPane({
  fileId,
  fileName,
  mimeType,
  asAdmin,
  tenantToken,
  compact = false,
}: FilePreviewPaneProps): ReactElement {
  const [reloadTick, setReloadTick] = useState(0);
  const [loadingFile, setLoadingFile] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [resolvedMime, setResolvedMime] = useState<string>(() =>
    inferMimeType(null, mimeType, fileName),
  );
  const [zoom, setZoom] = useState<ZoomLevel>(1);

  // PDF canvas state
  const [pdfNumPages, setPdfNumPages] = useState(0);
  const [pdfPage, setPdfPage] = useState(1);
  const [pdfRendering, setPdfRendering] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfReadyTick, setPdfReadyTick] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportBoxRef = useRef<HTMLDivElement | null>(null);
  const pdfDocRef = useRef<PdfDocumentHandle | null>(null);
  const pdfTaskRef = useRef<PdfLoadingTaskHandle | null>(null);

  const isPdf = resolvedMime === 'application/pdf';
  const isImage = resolvedMime.startsWith('image/');

  // 1. Fetch protected file as object URL and revoke cleanly on change/unmount
  useEffect(() => {
    let cancelled = false;
    let createdUrl: string | null = null;

    setLoadingFile(true);
    setLoadError(null);
    setPdfError(null);
    setBlobUrl(null);
    setZoom(1);
    setPdfPage(1);
    setPdfNumPages(0);

    fetchProtectedFileBlobUrl(fileId, { asAdmin, tenantToken })
      .then((res) => {
        if (cancelled) {
          URL.revokeObjectURL(res.url);
          return;
        }
        createdUrl = res.url;
        setBlobUrl(res.url);
        setResolvedMime(inferMimeType(res.mimeType, mimeType, fileName));
        setLoadingFile(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Unable to load this file right now.';
        setLoadError(message);
        setLoadingFile(false);
      });

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [fileId, asAdmin, tenantToken, mimeType, fileName, reloadTick]);

  // 2. Load PDF document via pdfjs-dist when blobUrl is a PDF
  useEffect(() => {
    if (!blobUrl || !isPdf) return;

    let cancelled = false;
    setPdfError(null);
    setPdfRendering(true);

    const loadPdf = async () => {
      try {
        const response = await fetch(blobUrl);
        if (!response.ok) {
          throw new Error('Could not read PDF file data.');
        }
        const buffer = await response.arrayBuffer();
        if (cancelled) return;

        const pdfjs = await import('pdfjs-dist');
        if (pdfjs.GlobalWorkerOptions.workerSrc !== PDF_WORKER_SRC) {
          pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC;
        }

        const task = pdfjs.getDocument({
          data: new Uint8Array(buffer),
        }) as unknown as PdfLoadingTaskHandle;
        pdfTaskRef.current = task;

        const doc = await task.promise;
        if (cancelled) {
          await doc.cleanup();
          await task.destroy();
          return;
        }

        pdfDocRef.current = doc;
        setPdfNumPages(doc.numPages);
        setPdfPage(1);
        setPdfReadyTick((t) => t + 1);
      } catch (err: unknown) {
        if (cancelled) return;
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Could not render this PDF document.';
        setPdfError(message);
        setPdfRendering(false);
      }
    };

    void loadPdf();

    return () => {
      cancelled = true;
      const doc = pdfDocRef.current;
      const task = pdfTaskRef.current;
      pdfDocRef.current = null;
      pdfTaskRef.current = null;
      if (doc) {
        void doc.cleanup().catch(() => undefined);
      }
      if (task) {
        void task.destroy().catch(() => undefined);
      }
    };
  }, [blobUrl, isPdf]);

  // 3. Render active PDF page onto <canvas> at selected zoom with HiDPI scaling
  useEffect(() => {
    if (!isPdf || !pdfDocRef.current || pdfNumPages === 0) return;

    let cancelled = false;
    let activeRenderTask: { cancel: () => void } | null = null;

    const renderPage = async () => {
      const doc = pdfDocRef.current;
      const canvas = canvasRef.current;
      if (!doc || !canvas) return;

      setPdfRendering(true);
      setPdfError(null);

      try {
        const clampedPage = Math.max(1, Math.min(pdfPage, doc.numPages));
        const page = await doc.getPage(clampedPage);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const containerWidth = Math.max(
          260,
          (viewportBoxRef.current?.clientWidth ?? (compact ? 420 : 620)) - 24,
        );
        const fitScale = Math.min(1.6, containerWidth / Math.max(1, baseViewport.width));
        const logicalScale = fitScale * zoom;
        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2.5);

        const renderViewport = page.getViewport({ scale: logicalScale * dpr });
        const logicalViewport = page.getViewport({ scale: logicalScale });

        canvas.width = Math.max(1, Math.floor(renderViewport.width));
        canvas.height = Math.max(1, Math.floor(renderViewport.height));
        canvas.style.width = `${Math.floor(logicalViewport.width)}px`;
        canvas.style.height = `${Math.floor(logicalViewport.height)}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Browser canvas rendering is unavailable.');
        }

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const renderTask = page.render({
          canvas,
          canvasContext: ctx,
          viewport: renderViewport,
        });
        activeRenderTask = renderTask;

        await renderTask.promise;
        if (!cancelled) {
          setPdfRendering(false);
        }
      } catch (err: unknown) {
        if (cancelled) return;
        const isCancelledError =
          err instanceof Error &&
          (err.name === 'RenderingCancelledException' ||
            err.message.toLowerCase().includes('cancel'));
        if (isCancelledError) return;
        setPdfError(err instanceof Error ? err.message : 'Failed to render PDF page.');
        setPdfRendering(false);
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      if (activeRenderTask) {
        try {
          activeRenderTask.cancel();
        } catch {
          // Ignore cancel errors on already completed tasks.
        }
      }
    };
  }, [isPdf, pdfNumPages, pdfPage, zoom, compact, pdfReadyTick]);

  const handleDownload = useCallback(() => {
    if (!blobUrl) return;
    const anchor = document.createElement('a');
    anchor.href = blobUrl;
    anchor.download = sanitizeDownloadName(fileName, resolvedMime);
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  }, [blobUrl, fileName, resolvedMime]);

  const displayName = sanitizeDownloadName(fileName, resolvedMime);
  const controlHeightClass = compact ? 'min-h-[44px] sm:min-h-[34px]' : 'min-h-[44px]';

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-[#E4E4E7] bg-white">
      {/* Controls bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E4E4E7] bg-[#FAFAFA] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#E4E4E7] bg-white text-zinc-600">
            {isPdf ? <FileText className="h-3.5 w-3.5" /> : <ImageIcon className="h-3.5 w-3.5" />}
          </span>
          <span className="truncate text-xs font-medium text-zinc-700" title={displayName}>
            {displayName}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* PDF page controls */}
          {isPdf && pdfNumPages > 1 ? (
            <div className="inline-flex items-center rounded-lg border border-[#E4E4E7] bg-white">
              <button
                type="button"
                onClick={() => setPdfPage((p) => Math.max(1, p - 1))}
                disabled={pdfPage <= 1}
                aria-label="Previous page"
                className={`inline-flex ${controlHeightClass} min-w-[38px] items-center justify-center rounded-l-lg px-2 text-zinc-700 transition-colors hover:bg-[#F4F4F5] disabled:opacity-40`}
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="px-2 text-xs font-medium text-zinc-700 tabular-nums">
                {pdfPage} / {pdfNumPages}
              </span>
              <button
                type="button"
                onClick={() => setPdfPage((p) => Math.min(pdfNumPages, p + 1))}
                disabled={pdfPage >= pdfNumPages}
                aria-label="Next page"
                className={`inline-flex ${controlHeightClass} min-w-[38px] items-center justify-center rounded-r-lg px-2 text-zinc-700 transition-colors hover:bg-[#F4F4F5] disabled:opacity-40`}
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          ) : null}

          {/* Zoom segmented control */}
          {blobUrl && (isPdf || isImage) ? (
            <div
              className="inline-flex items-center rounded-lg border border-[#E4E4E7] bg-white p-0.5"
              role="group"
              aria-label="Zoom level"
            >
              {ZOOM_LEVELS.map((level) => {
                const active = zoom === level;
                return (
                  <button
                    key={level}
                    type="button"
                    onClick={() => setZoom(level)}
                    className={`inline-flex ${
                      compact ? 'min-h-[40px] sm:min-h-[30px]' : 'min-h-[40px]'
                    } items-center justify-center rounded-md px-2.5 text-xs font-medium tabular-nums transition-colors ${
                      active
                        ? 'bg-[#18181B] text-white'
                        : 'text-zinc-600 hover:bg-[#F4F4F5] hover:text-[#18181B]'
                    }`}
                  >
                    {level}x
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* Download button */}
          <button
            type="button"
            onClick={handleDownload}
            disabled={!blobUrl}
            className={`inline-flex ${controlHeightClass} items-center gap-1.5 rounded-lg border border-[#E4E4E7] bg-white px-3 text-xs font-medium text-[#18181B] transition-colors hover:bg-[#F4F4F5] disabled:opacity-40`}
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download</span>
          </button>
        </div>
      </div>

      {/* Viewer Surface */}
      <div
        ref={viewportBoxRef}
        className={`relative overflow-auto bg-[#F4F4F5] ${
          compact ? 'max-h-[420px] min-h-[240px]' : 'max-h-[68dvh] min-h-[300px]'
        }`}
      >
        {loadingFile ? (
          <div className="flex min-h-[260px] flex-col items-center justify-center gap-2.5 p-6 text-zinc-500">
            <Loader2 className="h-5 w-5 animate-spin text-zinc-600" />
            <p className="text-xs font-medium">Loading document…</p>
          </div>
        ) : loadError ? (
          <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 p-6 text-center">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#FECDD3] bg-[#FFF1F2] text-[#BE123C]">
              <AlertCircle className="h-5 w-5" />
            </span>
            <div className="max-w-xs space-y-1">
              <p className="text-sm font-medium text-[#18181B]">Could not load file</p>
              <p className="text-xs text-zinc-500">{loadError}</p>
            </div>
            <button
              type="button"
              onClick={() => setReloadTick((n) => n + 1)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E4E4E7] bg-white px-4 text-xs font-medium text-[#18181B] hover:bg-[#FAFAFA]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Try again</span>
            </button>
          </div>
        ) : isPdf ? (
          <div className="relative flex min-h-[280px] w-full flex-col items-center p-3">
            {pdfError ? (
              <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 text-center">
                <p className="text-sm font-medium text-[#BE123C]">{pdfError}</p>
                <button
                  type="button"
                  onClick={handleDownload}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#18181B] px-4 text-xs font-medium text-white"
                >
                  <Download className="h-4 w-4" />
                  <span>Download PDF instead</span>
                </button>
              </div>
            ) : (
              <>
                {pdfRendering ? (
                  <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-[#F4F4F5]/75">
                    <div className="inline-flex items-center gap-2 rounded-full border border-[#E4E4E7] bg-white px-3 py-1.5 text-xs font-medium text-zinc-700">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Rendering PDF…</span>
                    </div>
                  </div>
                ) : null}
                <canvas
                  ref={canvasRef}
                  className="block rounded-lg border border-[#E4E4E7] bg-white"
                />
              </>
            )}
          </div>
        ) : isImage && blobUrl ? (
          <div className="flex min-h-[260px] w-full items-start justify-center p-3">
            <img
              src={blobUrl}
              alt={displayName}
              style={{
                width: zoom === 1 ? '100%' : `${zoom * 100}%`,
                maxWidth: zoom === 1 ? '100%' : 'none',
              }}
              className="h-auto rounded-lg border border-[#E4E4E7] bg-white object-contain"
            />
          </div>
        ) : (
          <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 p-6 text-center">
            <FileText className="h-8 w-8 text-zinc-400" />
            <p className="text-xs text-zinc-600">
              Preview unavailable for this file type. Use Download to view it.
            </p>
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#18181B] px-4 text-xs font-medium text-white"
            >
              <Download className="h-4 w-4" />
              <span>Download File</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function FileViewerModal({
  open,
  onClose,
  fileId,
  fileName,
  mimeType,
  asAdmin,
  tenantToken,
}: FileViewerModalProps): ReactElement | null {
  if (!open || !fileId) return null;

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={fileName?.trim() || 'Document Viewer'}
      subtitle={
        mimeType === 'application/pdf' || fileName?.toLowerCase().endsWith('.pdf')
          ? 'PDF Document'
          : 'Receipt / Attachment'
      }
      maxWidthClass="sm:max-w-3xl"
    >
      <FilePreviewPane
        fileId={fileId}
        fileName={fileName}
        mimeType={mimeType}
        asAdmin={asAdmin}
        tenantToken={tenantToken}
      />
    </ModalSheet>
  );
}
