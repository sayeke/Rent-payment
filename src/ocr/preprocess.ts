/**
 * Browser Canvas preprocessing for Malaysian mobile bank screenshots before Tesseract OCR.
 *
 * Pipeline:
 * 1. Auto-crop dark framing bars (e.g. iOS Quick Look / WhatsApp viewer chrome) around a bright receipt card.
 * 2. Resize to 1200–1600px target width (downscales 3x Retina screenshots; upscales compressed WhatsApp images).
 * 3. Compute mean luminance over central 80% region; if < 128 (dark mode e.g. Maybank MAE dark UI), invert RGB.
 * 4. Extract ink-preserving grayscale (`0.25 * lum + 0.75 * min(R,G,B)`) and apply 1st–99th percentile contrast stretch.
 * 5. Add a 16px solid white border around the canvas to aid Tesseract text-line segmentation.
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
  /** When true, skips dark viewer-chrome auto-cropping (used for uncropped fallback pass). */
  skipAutoCrop?: boolean;
}

export interface BrightCardBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  cropped: boolean;
}

export interface PreprocessResult {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  meanLuminance: number;
  wasInverted: boolean;
  wasCropped: boolean;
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
 * Detects dark viewer framing bars (e.g. iOS Quick Look / WhatsApp / Android dark chrome)
 * enclosing a contiguous bright receipt card, and returns the card crop bounds.
 * Full-screen dark-mode banking apps (no bright card band) return `cropped: false`.
 */
export function detectBrightCardBounds(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): BrightCardBounds {
  const full: BrightCardBounds = { x: 0, y: 0, width, height, cropped: false };
  if (width < 40 || height < 40) return full;

  const darkRowThreshold = 45;
  const brightRowThreshold = 165;
  const minBarFraction = 0.06;
  const minCardFraction = 0.25;
  const xStep = Math.max(1, Math.floor(width / 200));

  const rowMeans = new Float32Array(height);
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width * 4;
    let sum = 0;
    let count = 0;
    for (let x = 0; x < width; x += xStep) {
      const idx = rowOffset + x * 4;
      sum +=
        0.299 * (rgba[idx] ?? 0) +
        0.587 * (rgba[idx + 1] ?? 0) +
        0.114 * (rgba[idx + 2] ?? 0);
      count += 1;
    }
    rowMeans[y] = count > 0 ? sum / count : 255;
  }

  // Find longest contiguous bright vertical band.
  let bestTop = 0;
  let bestBot = 0;
  let curStart = -1;
  for (let y = 0; y < height; y += 1) {
    if (rowMeans[y] >= brightRowThreshold) {
      if (curStart < 0) curStart = y;
    } else if (curStart >= 0) {
      if (y - curStart > bestBot - bestTop) {
        bestTop = curStart;
        bestBot = y;
      }
      curStart = -1;
    }
  }
  if (curStart >= 0 && height - curStart > bestBot - bestTop) {
    bestTop = curStart;
    bestBot = height;
  }

  let yTop = 0;
  let yBot = height;
  const brightHeight = bestBot - bestTop;
  if (brightHeight >= height * minCardFraction) {
    let topDarkRows = 0;
    for (let y = 0; y < bestTop; y += 1) {
      if (rowMeans[y] < darkRowThreshold) topDarkRows += 1;
    }
    let botDarkRows = 0;
    for (let y = bestBot; y < height; y += 1) {
      if (rowMeans[y] < darkRowThreshold) botDarkRows += 1;
    }

    const hasTopBar = topDarkRows >= height * minBarFraction;
    const hasBotBar = botDarkRows >= height * minBarFraction;

    if (hasTopBar) {
      yTop = Math.max(0, bestTop - 8);
    }
    if (hasBotBar) {
      yBot = Math.min(height, bestBot + 8);
    }
  }

  // Check for dark left/right framing bars within the vertical card band.
  const bandHeight = yBot - yTop;
  const yStep = Math.max(1, Math.floor(bandHeight / 200));
  const colMeans = new Float32Array(width);
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    let count = 0;
    for (let y = yTop; y < yBot; y += yStep) {
      const idx = (y * width + x) * 4;
      sum +=
        0.299 * (rgba[idx] ?? 0) +
        0.587 * (rgba[idx + 1] ?? 0) +
        0.114 * (rgba[idx + 2] ?? 0);
      count += 1;
    }
    colMeans[x] = count > 0 ? sum / count : 255;
  }

  let bestLeft = 0;
  let bestRight = 0;
  let curLeft = -1;
  for (let x = 0; x < width; x += 1) {
    if (colMeans[x] >= brightRowThreshold) {
      if (curLeft < 0) curLeft = x;
    } else if (curLeft >= 0) {
      if (x - curLeft > bestRight - bestLeft) {
        bestLeft = curLeft;
        bestRight = x;
      }
      curLeft = -1;
    }
  }
  if (curLeft >= 0 && width - curLeft > bestRight - bestLeft) {
    bestLeft = curLeft;
    bestRight = width;
  }

  let xLeft = 0;
  let xRight = width;
  const brightWidth = bestRight - bestLeft;
  if (brightWidth >= width * minCardFraction) {
    let leftDarkCols = 0;
    for (let x = 0; x < bestLeft; x += 1) {
      if (colMeans[x] < darkRowThreshold) leftDarkCols += 1;
    }
    let rightDarkCols = 0;
    for (let x = bestRight; x < width; x += 1) {
      if (colMeans[x] < darkRowThreshold) rightDarkCols += 1;
    }

    if (leftDarkCols >= width * minBarFraction) {
      xLeft = Math.max(0, bestLeft - 8);
    }
    if (rightDarkCols >= width * minBarFraction) {
      xRight = Math.min(width, bestRight + 8);
    }
  }

  const cropW = xRight - xLeft;
  const cropH = yBot - yTop;
  const areaRatio = (cropW * cropH) / (width * height);

  // Only crop when removing >= 8% framing area while preserving >= 25% on each axis.
  if (
    areaRatio <= 0.92 &&
    cropW >= width * minCardFraction &&
    cropH >= height * minCardFraction
  ) {
    return { x: xLeft, y: yTop, width: cropW, height: cropH, cropped: true };
  }

  return full;
}

/**
 * Applies in-place OCR preprocessing to an RGBA pixel buffer:
 * - Detects dark mode via central 80% luminance (< threshold) and inverts if dark.
 * - Extracts ink-preserving grayscale (`0.25 * lum + 0.75 * min(R,G,B)`) so colored text
 *   (e.g. green "Successful", red bank logos) stays dark and crisp instead of fading to mid-grey.
 * - Stretches 1st–99th percentile luminance to [0, 255].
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

    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const minCh = Math.min(r, g, b);
    const ink = Math.min(255, Math.max(0, Math.round(0.25 * lum + 0.75 * minCh)));
    gray[i] = ink;
    histogram[ink] += 1;
  }

  const p1Target = Math.floor(pixelCount * 0.01);
  const p99Target = Math.ceil(pixelCount * 0.99);

  let cumulative = 0;
  let p1 = 0;
  let p99 = 255;
  let foundP1 = false;

  for (let v = 0; v < 256; v += 1) {
    cumulative += histogram[v];
    if (!foundP1 && cumulative >= p1Target) {
      p1 = v;
      foundP1 = true;
    }
    if (cumulative >= p99Target) {
      p99 = v;
      break;
    }
  }

  const span = p99 - p1;
  const shouldStretch = span > 10;

  for (let i = 0; i < pixelCount; i += 1) {
    let val = gray[i];
    if (shouldStretch) {
      val = Math.round(((val - p1) * 255) / span);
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
    let cropX = 0;
    let cropY = 0;
    let cropW = naturalWidth;
    let cropH = naturalHeight;
    let wasCropped = false;

    if (!options?.skipAutoCrop) {
      const probeScale = naturalWidth > 1200 ? 1200 / naturalWidth : 1;
      const probeW = Math.max(1, Math.round(naturalWidth * probeScale));
      const probeH = Math.max(1, Math.round(naturalHeight * probeScale));
      const probeCanvas = document.createElement('canvas');
      probeCanvas.width = probeW;
      probeCanvas.height = probeH;
      const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });
      if (probeCtx) {
        probeCtx.fillStyle = '#FFFFFF';
        probeCtx.fillRect(0, 0, probeW, probeH);
        probeCtx.drawImage(drawable, 0, 0, probeW, probeH);
        const probeData = probeCtx.getImageData(0, 0, probeW, probeH);
        const bounds = detectBrightCardBounds(probeData.data, probeW, probeH);
        if (bounds.cropped) {
          cropX = Math.max(0, Math.floor(bounds.x / probeScale));
          cropY = Math.max(0, Math.floor(bounds.y / probeScale));
          cropW = Math.max(1, Math.min(naturalWidth - cropX, Math.ceil(bounds.width / probeScale)));
          cropH = Math.max(1, Math.min(naturalHeight - cropY, Math.ceil(bounds.height / probeScale)));
          wasCropped = true;
        }
      }
    }

    const { targetWidth, targetHeight, scaleFactor } = computePreprocessDimensions(
      cropW,
      cropH,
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
    workCtx.drawImage(drawable, cropX, cropY, cropW, cropH, 0, 0, targetWidth, targetHeight);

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
      wasCropped,
      scaleFactor,
    };
  } finally {
    cleanup();
  }
}
