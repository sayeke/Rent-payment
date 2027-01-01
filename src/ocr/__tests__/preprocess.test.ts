import { describe, expect, it } from 'vitest';
import {
  applyOcrImageTransform,
  detectBrightCardBounds,
} from '../preprocess';

function makeSolidBuffer(width: number, height: number, r: number, g: number, b: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = 255;
  }
  return buf;
}

describe('preprocess — detectBrightCardBounds & ink-preserving grayscale', () => {
  it('crops dark top and bottom viewer bars (iOS Quick Look / WhatsApp) around a bright receipt card', () => {
    const width = 200;
    const height = 400;
    const rgba = makeSolidBuffer(width, height, 10, 10, 10);

    // Bright white receipt card in vertical middle (y: 80..320)
    for (let y = 80; y < 320; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 250;
        rgba[idx + 1] = 250;
        rgba[idx + 2] = 250;
      }
    }

    const bounds = detectBrightCardBounds(rgba, width, height);
    expect(bounds.cropped).toBe(true);
    expect(bounds.x).toBe(0);
    expect(bounds.width).toBe(width);
    expect(bounds.y).toBeGreaterThanOrEqual(70);
    expect(bounds.y).toBeLessThanOrEqual(80);
    expect(bounds.y + bounds.height).toBeGreaterThanOrEqual(320);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(330);
  });

  it('leaves a full-screen dark-mode banking app receipt uncropped', () => {
    const width = 200;
    const height = 400;
    const rgba = makeSolidBuffer(width, height, 22, 24, 28);

    // Add a few bright white text rows (still dark overall, no contiguous bright card >= 25%)
    for (let y = 120; y < 140; y += 1) {
      for (let x = 30; x < 170; x += 1) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 240;
        rgba[idx + 1] = 240;
        rgba[idx + 2] = 240;
      }
    }

    const bounds = detectBrightCardBounds(rgba, width, height);
    expect(bounds.cropped).toBe(false);
    expect(bounds.x).toBe(0);
    expect(bounds.y).toBe(0);
    expect(bounds.width).toBe(width);
    expect(bounds.height).toBe(height);
  });

  it('keeps colored ink (teal-green #2EB886) dark (< 90) on white background (255)', () => {
    const width = 20;
    const height = 20;
    const rgba = makeSolidBuffer(width, height, 255, 255, 255);

    // Paint a small teal-green text block (#2EB886 -> R=46, G=184, B=134)
    for (let y = 8; y < 12; y += 1) {
      for (let x = 6; x < 14; x += 1) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 46;
        rgba[idx + 1] = 184;
        rgba[idx + 2] = 134;
      }
    }

    const result = applyOcrImageTransform(rgba, width, height);
    expect(result.wasInverted).toBe(false);

    // White background pixel stays pure white
    expect(rgba[0]).toBe(255);
    expect(rgba[1]).toBe(255);
    expect(rgba[2]).toBe(255);

    // Teal-green ink pixel becomes dark ink (< 90) thanks to min(R,G,B) weighting
    const inkIdx = (9 * width + 9) * 4;
    expect(rgba[inkIdx]).toBeLessThan(90);
    expect(rgba[inkIdx + 1]).toBeLessThan(90);
    expect(rgba[inkIdx + 2]).toBeLessThan(90);
  });
});
