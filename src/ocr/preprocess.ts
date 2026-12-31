/**
 * Browser Canvas preprocessing for Malaysian mobile bank screenshots before Tesseract OCR.
 *
 * Pipeline:
 * 1. Resize to 1200–1600px target width (downscales 3x Retina screenshots; upscales compressed WhatsApp images).
 * 2. Compute mean luminance over central 80% region; if < 128 (dark mode e.g. Maybank MAE dark UI), invert RGB.
 * 3. Convert to grayscale and apply 2nd–98th percentile contrast stretch (preserves faint labels & colored badges).
 * 4. Add a 16px solid white border around the canvas to aid Tesseract text-line segmentation.
 */

export interface PreprocessOptions {
  /** Minimum target width before padding (upscales small screenshots). Defaults to `1200`. */
  minWidth?: number;
  /** Maximum target width before padding (downscales 3x Retina screenshots). Defaults to `1600`. */
  maxWidth?: number;
  /** Maximum height cap to keep mobile Safari canvas memory safe. Defaults to `4000`. */
  maxHeight?: number;
  /** Maximum upscale multiplier for tiny images. Defaults to `2.5`. */
  maxUpscale?: number;
  /** Mean central luminance threshold below which dark-mode inversion triggers. Defaults to `128`. */
  darkModeThreshold?: number;
  /** White border padding in pixels around each edge. Defaults to `16`. */
  borderPx?: number;
}

export interface PreprocessResult {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  meanLuminance: number;
  wasInverted: boolean;
  scaleFactor: number;
}

export type ImageSource = File | Blob | HTMLImageElement | HTMLCanvasElement | ImageBitmap;

/**
 * Computes average perceptual luminance (0–255) over the central 80% of an RGBA pixel buffer.
 */
export function computeCentralLuminance(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): number {
  if (width <= 0 || height <= 0) return 255;

  const xStart = Math.floor(width * 0.1);
  const xEnd = Math.max(xStart + 1, Math.ceil(width * 0.9));
  const yStart = Math.floor(height * 0.1);
  const yEnd = Math.max(yStart + 1, Math.ceil(height * 0.9));

  let sum = 0;
  let count = 0;

  for (let y = yStart; y < yEnd; y += 1) {
    const rowOffset = y * width * 4;
    for (let x = xStart; x < xEnd; x += 1) {
      const idx = rowOffset + x * 4;
      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      sum += 0.299 * r + 0.587 * g + 0.114 * b;
      count += 1;
    }
  }

  return count > 0 ? sum / count : 255;
}

/**
 * Applies in-place OCR preprocessing to an RGBA pixel buffer:
 * - Detects dark mode via central 80% luminance (< threshold) and inverts if dark.
 * - Converts to grayscale and stretches 2nd–98th percentile luminance to [0, 255].
 */
export function applyOcrImageTransform(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  darkModeThreshold = 128,
): { meanLuminance: number; wasInverted: boolean } {
  const pixelCount = width * height;
  if (pixelCount <= 0) {
    return { meanLuminance: 255, wasInverted: false };
  }

  const meanLuminance = computeCentralLuminance(rgba, width, height);
  const wasInverted = meanLuminance < darkModeThreshold;

  const gray = new Uint8Array(pixelCount);
  const histogram = new Uint32Array(256);

  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    let r = rgba[idx] ?? 0;
    let g = rgba[idx + 1] ?? 0;
    let b = rgba[idx + 2] ?? 0;

    if (wasInverted) {
      r = 255 - r;
      g = 255 - g;
      b = 255 - b;
    }

    const lum = Math.min(255, Math.max(0, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));
    gray[i] = lum;
    histogram[lum] += 1;
  }

  const p2Target = Math.floor(pixelCount * 0.02);
  const p98Target = Math.ceil(pixelCount * 0.98);

  let cumulative = 0;
  let p2 = 0;
  let p98 = 255;
  let foundP2 = false;

  for (let v = 0; v < 256; v += 1) {
    cumulative += histogram[v];
    if (!foundP2 && cumulative >= p2Target) {
      p2 = v;
      foundP2 = true;
    }
    if (cumulative >= p98Target) {
      p98 = v;
      break;
    }
  }

  const span = p98 - p2;
  const shouldStretch = span > 10;

  for (let i = 0; i < pixelCount; i += 1) {
    let val = gray[i];
    if (shouldStretch) {
      val = Math.round(((val - p2) * 255) / span);
      if (val < 0) val = 0;
      else if (val > 255) val = 255;
    }

    const idx = i * 4;
    rgba[idx] = val;
    rgba[idx + 1] = val;
    rgba[idx + 2] = val;
    rgba[idx + 3] = 255;
  }

  return { meanLuminance, wasInverted };
}

async function decodeImageSource(
  source: ImageSource,
): Promise<{
  drawable: HTMLImageElement | HTMLCanvasElement | ImageBitmap;
  naturalWidth: number;
  naturalHeight: number;
  cleanup: () => void;
}> {
  if (typeof HTMLCanvasElement !== 'undefined' && source instanceof HTMLCanvasElement) {
    return {
      drawable: source,
      naturalWidth: source.width,
      naturalHeight: source.height,
      cleanup: () => {},
    };
  }

  if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) {
    return {
      drawable: source,
      naturalWidth: source.width,
      naturalHeight: source.height,
      cleanup: () => {},
    };
  }

  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    return {
      drawable: source,
      naturalWidth: source.naturalWidth || source.width,
      naturalHeight: source.naturalHeight || source.height,
      cleanup: () => {},
    };
  }

  if (!(source instanceof Blob)) {
    throw new TypeError('Unsupported image source for OCR preprocessing');
  }

  // Blob or File
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(source);
      return {
        drawable: bitmap,
        naturalWidth: bitmap.width,
        naturalHeight: bitmap.height,
        cleanup: () => {
          bitmap.close();
        },
      };
    } catch {
      // Fall back to HTMLImageElement decoding below (e.g. older Safari quirks).
    }
  }

  const objectUrl = URL.createObjectURL(source);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode receipt image'));
      el.src = objectUrl;
    });
    return {
      drawable: img,
      naturalWidth: img.naturalWidth || img.width,
      naturalHeight: img.naturalHeight || img.height,
      cleanup: () => {
        URL.revokeObjectURL(objectUrl);
      },
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

/**
 * Computes scaled dimensions targeting `[minWidth, maxWidth]` while respecting
 * `maxUpscale` and `maxHeight` caps for mobile Safari safety.
 */
export function computePreprocessDimensions(
  naturalWidth: number,
  naturalHeight: number,
  options?: Pick<PreprocessOptions, 'minWidth' | 'maxWidth' | 'maxHeight' | 'maxUpscale'>,
): { targetWidth: number; targetHeight: number; scaleFactor: number } {
  const minWidth = options?.minWidth ?? 1200;
  const maxWidth = options?.maxWidth ?? 1600;
  const maxHeight = options?.maxHeight ?? 4000;
  const maxUpscale = options?.maxUpscale ?? 2.5;

  if (naturalWidth <= 0 || naturalHeight <= 0) {
    throw new RangeError(`Invalid image dimensions: ${naturalWidth}x${naturalHeight}`);
  }

  let scale = 1;
  if (naturalWidth > maxWidth) {
    scale = maxWidth / naturalWidth;
  } else if (naturalWidth < minWidth) {
    scale = Math.min(minWidth / naturalWidth, maxUpscale);
  }

  if (naturalHeight * scale > maxHeight) {
    scale = maxHeight / naturalHeight;
  }

  const targetWidth = Math.max(1, Math.round(naturalWidth * scale));
  const targetHeight = Math.max(1, Math.round(naturalHeight * scale));

  return { targetWidth, targetHeight, scaleFactor: scale };
}

/**
 * Preprocesses a receipt image into an OCR-ready `HTMLCanvasElement`.
 */
export async function preprocessImageToCanvas(
  source: ImageSource,
  options?: PreprocessOptions,
): Promise<PreprocessResult> {
  if (typeof document === 'undefined') {
    throw new Error('preprocessImageToCanvas requires a browser DOM environment');
  }

  const borderPx = Math.max(0, Math.round(options?.borderPx ?? 16));
  const darkModeThreshold = options?.darkModeThreshold ?? 128;

  const { drawable, naturalWidth, naturalHeight, cleanup } = await decodeImageSource(source);

  try {
    const { targetWidth, targetHeight, scaleFactor } = computePreprocessDimensions(
      naturalWidth,
      naturalHeight,
      options,
    );

    const workCanvas = document.createElement('canvas');
    workCanvas.width = targetWidth;
    workCanvas.height = targetHeight;
    const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });
    if (!workCtx) {
      throw new Error('Unable to acquire 2D canvas context for OCR preprocessing');
    }

    // Fill white first in case source PNG has transparency.
    workCtx.fillStyle = '#FFFFFF';
    workCtx.fillRect(0, 0, targetWidth, targetHeight);
    workCtx.imageSmoothingEnabled = true;
    workCtx.imageSmoothingQuality = 'high';
    workCtx.drawImage(drawable, 0, 0, targetWidth, targetHeight);

    const imageData = workCtx.getImageData(0, 0, targetWidth, targetHeight);
    const { meanLuminance, wasInverted } = applyOcrImageTransform(
      imageData.data,
      targetWidth,
      targetHeight,
      darkModeThreshold,
    );
    workCtx.putImageData(imageData, 0, 0);

    // Output canvas with 16px white padding border.
    const outCanvas = document.createElement('canvas');
    outCanvas.width = targetWidth + borderPx * 2;
    outCanvas.height = targetHeight + borderPx * 2;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) {
      throw new Error('Unable to acquire output 2D canvas context');
    }

    outCtx.fillStyle = '#FFFFFF';
    outCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    outCtx.drawImage(workCanvas, borderPx, borderPx);

    return {
      canvas: outCanvas,
      width: outCanvas.width,
      height: outCanvas.height,
      meanLuminance,
      wasInverted,
      scaleFactor,
    };
  } finally {
    cleanup();
  }
}
