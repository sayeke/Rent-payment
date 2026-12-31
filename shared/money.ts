import type { Sen } from './types';

export interface FormatRmOptions {
  /** Include `'RM '` prefix. Defaults to `true`. */
  showCurrency?: boolean;
  /** Format integer part with comma grouping (e.g. `1,400.00`). Defaults to `true`. */
  thousandsSeparator?: boolean;
}

export interface FormatSignedRmOptions extends FormatRmOptions {
  /** When true, omits trailing `.00` and trims trailing zero in sen (e.g. `+RM 16.5`, `+RM 400`). Defaults to `false`. */
  compact?: boolean;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function formatIntegerWithGrouping(intStr: string, useGrouping: boolean): string {
  if (!useGrouping) return intStr;
  return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Converts a Ringgit amount (number or formatted string like `"RM 572.30"`, `"-6.6"`, `"1,400.00"`)
 * into integer sen without binary floating-point drift.
 */
export function rmToSen(amount: number | string): Sen {
  if (typeof amount === 'number') {
    if (!Number.isFinite(amount)) {
      throw new RangeError(`Invalid Ringgit amount: ${String(amount)}`);
    }
    if (amount === 0) return 0;
    // Use high-precision decimal string to prevent IEEE-754 half-cent drift (e.g., 1.005 * 100).
    return parseDecimalStringToSen(amount.toPrecision(15));
  }

  if (typeof amount !== 'string') {
    throw new RangeError(`Unsupported Ringgit input type: ${typeof amount}`);
  }

  const trimmed = amount.trim();
  if (!trimmed) {
    throw new RangeError('Ringgit amount string is empty');
  }

  // Strip optional leading/trailing sign and RM/MYR prefix plus commas/spaces.
  let cleaned = trimmed.replace(/\s+/g, '');
  let sign = 1;

  if (cleaned.startsWith('-')) {
    sign = -1;
    cleaned = cleaned.slice(1);
  } else if (cleaned.startsWith('+')) {
    cleaned = cleaned.slice(1);
  }

  cleaned = cleaned.replace(/^(?:RM|MYR)\.?/i, '');

  if (cleaned.startsWith('-')) {
    sign = -sign;
    cleaned = cleaned.slice(1);
  } else if (cleaned.startsWith('+')) {
    cleaned = cleaned.slice(1);
  }

  // Handle single comma used as decimal separator (e.g. "572,30") vs thousands separators ("1,400.00").
  if (/^\d+,\d{1,2}$/.test(cleaned) && !cleaned.includes('.')) {
    cleaned = cleaned.replace(',', '.');
  } else {
    cleaned = cleaned.replace(/,/g, '');
  }

  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) {
    throw new RangeError(`Unparseable Ringgit amount: "${amount}"`);
  }

  return normalizeZero(sign * parseDecimalStringToSen(cleaned));
}

function parseDecimalStringToSen(decimalStr: string): Sen {
  const num = Number(decimalStr);
  if (!Number.isFinite(num)) {
    throw new RangeError(`Invalid numeric Ringgit value: "${decimalStr}"`);
  }

  // Expand scientific notation cleanly if present (e.g., 1e-7 from toPrecision).
  const fixed = /e/i.test(decimalStr) ? num.toFixed(6) : decimalStr;
  const isNegative = fixed.startsWith('-');
  const unsigned = isNegative ? fixed.slice(1) : fixed;
  const [rawWhole = '0', rawFrac = ''] = unsigned.split('.');

  const wholePart = Number.parseInt(rawWhole || '0', 10);
  const paddedFrac = rawFrac.padEnd(3, '0');
  const firstTwo = Number.parseInt(paddedFrac.slice(0, 2), 10);
  const thirdDigit = Number.parseInt(paddedFrac[2] ?? '0', 10);
  const hasRemainderBeyondThird = /[1-9]/.test(paddedFrac.slice(3));

  let absSen = wholePart * 100 + firstTwo;
  // Standard half-away-from-zero rounding to nearest sen.
  if (thirdDigit > 5 || (thirdDigit === 5 && (hasRemainderBeyondThird || true))) {
    absSen += 1;
  }

  return normalizeZero(isNegative ? -absSen : absSen);
}

/**
 * Converts integer sen into Ringgit number (`57230` -> `572.3`).
 */
export function senToRm(sen: Sen): number {
  if (!Number.isFinite(sen)) {
    throw new RangeError(`Invalid sen value: ${String(sen)}`);
  }
  const intSen = Math.round(sen);
  return normalizeZero(intSen / 100);
}

/**
 * Formats integer sen as fixed 2-decimal MYR string (`57230` -> `'RM 572.30'`, `-660` -> `'-RM 6.60'`).
 */
export function formatRm(sen: Sen, options?: FormatRmOptions): string {
  if (!Number.isFinite(sen)) {
    throw new RangeError(`Invalid sen value: ${String(sen)}`);
  }
  const showCurrency = options?.showCurrency ?? true;
  const thousandsSeparator = options?.thousandsSeparator ?? true;

  const intSen = normalizeZero(Math.round(sen));
  const isNegative = intSen < 0;
  const absSen = Math.abs(intSen);

  const whole = Math.floor(absSen / 100);
  const cents = String(absSen % 100).padStart(2, '0');
  const wholeFormatted = formatIntegerWithGrouping(String(whole), thousandsSeparator);
  const prefix = `${isNegative ? '-' : ''}${showCurrency ? 'RM ' : ''}`;

  return `${prefix}${wholeFormatted}.${cents}`;
}

/**
 * Formats integer sen compactly for WhatsApp summaries & pills:
 * - Whole ringgit omits decimals (`40000` -> `'RM 400'`)
 * - Multiples of 10 sen use 1 decimal (`1650` -> `'RM 16.5'`, `2080` -> `'RM 20.8'`)
 * - Single-sen amounts use 2 decimals (`3333` -> `'RM 33.33'`)
 */
export function formatCompactRm(sen: Sen, options?: FormatRmOptions): string {
  if (!Number.isFinite(sen)) {
    throw new RangeError(`Invalid sen value: ${String(sen)}`);
  }
  const showCurrency = options?.showCurrency ?? true;
  const thousandsSeparator = options?.thousandsSeparator ?? true;

  const intSen = normalizeZero(Math.round(sen));
  const isNegative = intSen < 0;
  const absSen = Math.abs(intSen);

  const whole = Math.floor(absSen / 100);
  const remSen = absSen % 100;
  const wholeFormatted = formatIntegerWithGrouping(String(whole), thousandsSeparator);

  let numberPart = wholeFormatted;
  if (remSen !== 0) {
    if (remSen % 10 === 0) {
      numberPart = `${wholeFormatted}.${remSen / 10}`;
    } else {
      numberPart = `${wholeFormatted}.${String(remSen).padStart(2, '0')}`;
    }
  }

  const prefix = `${isNegative ? '-' : ''}${showCurrency ? 'RM ' : ''}`;
  return `${prefix}${numberPart}`;
}

/**
 * Formats integer sen with an explicit `+` / `-` sign (`1650` -> `'+RM 16.50'`, `-660` -> `'-RM 6.60'`, `0` -> `'RM 0.00'`).
 */
export function formatSignedRm(sen: Sen, options?: FormatSignedRmOptions): string {
  if (!Number.isFinite(sen)) {
    throw new RangeError(`Invalid sen value: ${String(sen)}`);
  }
  const compact = options?.compact ?? false;
  const intSen = normalizeZero(Math.round(sen));

  const formatter = compact ? formatCompactRm : formatRm;
  if (intSen === 0) {
    return formatter(0, options);
  }
  if (intSen > 0) {
    return `+${formatter(intSen, options)}`;
  }
  return formatter(intSen, options);
}
