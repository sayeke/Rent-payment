import type { RoundingMode, Sen } from './types';

function normalizeZero(value: number): Sen {
  return Object.is(value, -0) ? 0 : value;
}

/**
 * Rounds a raw per-tenant share (expressed in sen, possibly fractional) according to `mode`:
 *
 * - `'smart'` (default):
 *   Round raw share to nearest sen (`exactSen`). Check `rem = Math.abs(exactSen) % 10`:
 *   - If `rem >= 6` (e.g. `.36`, `.37`, `.38`, `.39`), round away from zero to next 10 sen (`.38` -> `.40`).
 *   - If `rem <= 5` (e.g. `.30`, `.33`, `.35`), keep as-is (`.33` stays `.33`).
 * - `'exact'`:
 *   Round to nearest integer sen (half away from zero).
 * - `'round_up_10'`:
 *   Ceil magnitude away from zero to the next 10 sen (`3333.33` -> `3340`, `2080` -> `2080`).
 */
export function roundShareSen(rawSen: number, mode: RoundingMode = 'smart'): Sen {
  if (!Number.isFinite(rawSen)) {
    throw new RangeError(`Invalid raw share sen: ${String(rawSen)}`);
  }
  if (rawSen === 0) return 0;

  const sign = rawSen < 0 ? -1 : 1;
  const absRaw = Math.abs(rawSen);

  if (mode === 'round_up_10') {
    // Eliminate tiny IEEE-754 overshoot like 2080.0000000000005 -> 2080.
    const nearestInt = Math.round(absRaw);
    const cleanedAbs = Math.abs(absRaw - nearestInt) < 1e-9 ? nearestInt : absRaw;
    const ceiled = Math.ceil(cleanedAbs / 10) * 10;
    return normalizeZero(sign * ceiled);
  }

  // Symmetric half-away-from-zero to nearest sen (avoids JS Math.round(-x.5) asymmetry).
  const absExactSen = Math.floor(absRaw + 0.5 + 1e-12);

  if (mode === 'exact') {
    return normalizeZero(sign * absExactSen);
  }

  // 'smart' mode
  const rem = absExactSen % 10;
  if (rem >= 6) {
    return normalizeZero(sign * (absExactSen + (10 - rem)));
  }
  return normalizeZero(sign * absExactSen);
}
