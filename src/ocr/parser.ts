/**
 * Pure TypeScript Malaysian bank receipt text parser & verification summary builder.
 *
 * ZERO DOM dependencies so it runs identically in browser and Vitest/Node.
 * Supports Maybank MAE/M2U, CIMB OCTO/Clicks, Public Bank, RHB, Hong Leong,
 * Bank Islam, AmBank, Affin, Touch 'n Go eWallet, and DuitNow receipts.
 */

import { formatRm, rmToSen } from '../../shared/money';
import type {
  CycleId,
  IsoTimestamp,
  OcrAmountCandidate,
  OcrAmountConfidence,
  OcrAmountMatchStatus,
  OcrDuplicateMatch,
  OcrParsedReceipt,
  OcrPayeeMatchStatus,
  OcrSourceKind,
  OcrTransactionStatus,
  OcrVerificationSummary,
  PaymentSubmissionStatus,
  Sen,
} from '../../shared/types';

export interface ReceiptParseConfig {
  /** Expected recipient name configured in HouseSettings (default: `'Muhammad Aryan Aares'`). */
  expectedPayeeName: string;
  /** Optional alternate payee names/abbreviations recognized by OCR. */
  payeeAliases?: string[];
  /** Expected recipient bank name configured in HouseSettings (default: `'CIMB'`). */
  expectedBankName?: string;
  /** Optional last 4 digits of recipient account number. */
  bankAccountLast4?: string;
  /** Expected amount due in integer sen (used strictly as a tie-breaker, never fabricates amounts). */
  expectedDueSen?: Sen;
  /** Billing cycle (`YYYY-MM`) used to flag receipts older than 35 days before the cycle. */
  billingCycleId?: CycleId;
  /** Optional reference date for deterministic age checks in tests. */
  referenceDate?: Date;
}

export interface DuplicateCheckRecord {
  id: string;
  status: PaymentSubmissionStatus;
  fileSha256?: string | null;
  referenceId?: string | null;
  ocrResult?: {
    referenceId?: string | null;
    normalizedReferenceId?: string | null;
  };
  cycleId?: CycleId;
  tenantName?: string;
  submittedAt?: IsoTimestamp;
}

export interface BuildOcrSummaryParams {
  rawText: string;
  sourceKind: OcrSourceKind;
  config: ReceiptParseConfig;
  expectedDueSen: Sen;
  fileSha256?: string | null;
  existingSubmissions?: readonly DuplicateCheckRecord[];
  excludeSubmissionId?: string;
  scannedAt?: IsoTimestamp;
}

// ============================================================================
// Constants & Dictionaries
// ============================================================================

const MALAY_TITLES_AND_PATRONYMICS = new Set([
  'BIN',
  'BINTI',
  'BTE',
  'BT',
  'EN',
  'ENCIK',
  'CIK',
  'PN',
  'PUAN',
  'MR',
  'MRS',
  'MS',
  'MISS',
  'DR',
  'TUAN',
  'TN',
  'HAJI',
  'HJ',
  'HAJAH',
  'HJH',
  'DATO',
  'DATUK',
  'DATIN',
  'TAN',
  'SRI',
  'AL',
  'AP',
  'SO',
  'DO',
  'ANAK',
  'AK',
]);

const MALAY_CANONICAL_MAP: Record<string, string> = {
  MOHD: 'MUHAMMAD',
  MUHD: 'MUHAMMAD',
  MD: 'MUHAMMAD',
  MHD: 'MUHAMMAD',
  MOHAMAD: 'MUHAMMAD',
  MOHAMMAD: 'MUHAMMAD',
  MUHAMAD: 'MUHAMMAD',
  MOHAMMED: 'MUHAMMAD',
  MUHAMMED: 'MUHAMMAD',
  ABD: 'ABDUL',
};

/** Very frequent Malaysian first/honorific tokens weighted lower so common first names never false-match. */
const COMMON_MALAY_TOKENS = new Set([
  'MUHAMMAD',
  'ABDUL',
  'NUR',
  'SITI',
  'AHMAD',
  'WAN',
  'SYED',
  'NIK',
  'NOR',
  'NOOR',
  'PUTRI',
  'PUTERI',
  'TENGKU',
  'RAJA',
  'MEGAT',
  'CHE',
]);

interface BankRule {
  canonical: string;
  patterns: RegExp[];
}

const BANK_RULES: BankRule[] = [
  {
    canonical: 'CIMB',
    patterns: [
      /\bcimb\b/i,
      /\bcimb\s*(?:bank|islamic|octo|ccto|0cto|clicks)\b/i,
      /\bocto\s+ref/i,
      /\bcibbmy/i,
    ],
  },
  {
    canonical: 'Maybank',
    patterns: [/\bmaybank(?:2u)?\b/i, /\bm2u\b/i, /\bmae\b/i, /malayan\s+banking/i, /\bmbbemy/i],
  },
  {
    canonical: 'Public Bank',
    patterns: [/public\s+(?:bank|islamic)/i, /\bpbe\b/i, /\bpbb\b/i, /\bpbbemy/i],
  },
  {
    canonical: 'RHB',
    patterns: [/\brhb\b/i, /\brhb\s+(?:bank|islamic|now)\b/i, /\brhbbmy/i],
  },
  {
    canonical: 'Hong Leong',
    patterns: [/hong\s+leong/i, /\bhlb\b/i, /hlb\s+connect/i, /\bhlbbmy/i],
  },
  {
    canonical: 'Bank Islam',
    patterns: [/bank\s+islam/i, /\bbimb\b/i, /\bbimbmy/i],
  },
  {
    canonical: 'AmBank',
    patterns: [/\bambank\b/i, /\bamonline\b/i, /\barbkmy/i],
  },
  {
    canonical: 'Affin',
    patterns: [/\baffin\b/i, /affin\s+(?:bank|islamic)/i, /\bphbmmy/i],
  },
  {
    canonical: 'Alliance Bank',
    patterns: [/\balliance\s+(?:bank|islamic)\b/i, /\bmfbbmy/i],
  },
  {
    canonical: 'BSN',
    patterns: [/\bbsn\b/i, /bank\s+simpanan\s+nasional/i],
  },
  {
    canonical: 'Bank Rakyat',
    patterns: [/\bbank\s+(?:kerjasama\s+)?rakyat\b/i],
  },
  {
    canonical: 'Bank Muamalat',
    patterns: [/\bbank\s+muamalat\b/i],
  },
  {
    canonical: 'MBSB',
    patterns: [/\bmbsb\s*bank\b/i],
  },
  {
    canonical: 'GXBank',
    patterns: [/\bgx\s*bank\b/i],
  },
  {
    canonical: 'Boost Bank',
    patterns: [/\bboost\s+bank\b/i],
  },
  {
    canonical: 'AEON Bank',
    patterns: [/\baeon\s+bank\b/i],
  },
  {
    canonical: 'OCBC',
    patterns: [/\bocbc\b/i],
  },
  {
    canonical: 'UOB',
    patterns: [/\buob\b/i],
  },
  {
    canonical: 'HSBC',
    patterns: [/\bhsbc\b/i],
  },
  {
    canonical: 'Standard Chartered',
    patterns: [/\bstandard\s+chartered\b/i],
  },
  {
    canonical: 'Agrobank',
    patterns: [/\bagro\s*bank\b/i],
  },
  {
    canonical: 'ShopeePay',
    patterns: [/\bshopee\s*pay\b/i],
  },
  {
    canonical: 'BigPay',
    patterns: [/\bbig\s*pay\b/i],
  },
  {
    canonical: "Touch 'n Go",
    patterns: [/touch\s*['’]?\s*n\s*['’]?\s*go/i, /\btng\s*(?:ewallet|digital)?\b/i],
  },
  {
    canonical: 'DuitNow',
    patterns: [/\bduit\s*now\b/i],
  },
];

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  januari: 1,
  feb: 2,
  february: 2,
  februari: 2,
  mar: 3,
  march: 3,
  mac: 3,
  apr: 4,
  april: 4,
  may: 5,
  mei: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  julai: 7,
  aug: 8,
  august: 8,
  ogo: 8,
  ogos: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  okt: 10,
  oktober: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
  dis: 12,
  disember: 12,
};

// ============================================================================
// Normalization & Utility Helpers
// ============================================================================

export function normalizeReferenceId(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const normalized = ref.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return normalized.length >= 6 ? normalized : null;
}

/**
 * Normalizes a Malaysian personal name into cleaned uppercase alphabetic tokens:
 * - Strips Malay titles/patronymics (`BIN`, `BINTI`, `BT`, `EN`, `CIK`, `MR`, `A/L`, `A/P`, etc.)
 * - Canonicalizes `MOHD` / `MUHD` / `MD` -> `MUHAMMAD`, `ABD` -> `ABDUL`
 * - Repairs common single-char OCR digit confusions (`0->O`, `1->I`, `5->S`) inside alphabetic tokens
 */
export function normalizeMalayName(raw: string): string[] {
  if (!raw) return [];

  // Strip slash patronymics before replacing punctuation so A/L and A/P do not leave stray A/L/P tokens.
  const preCleaned = raw
    .toUpperCase()
    .replace(/\b(?:A\/L|A\/P|S\/O|D\/O)\b/g, ' ')
    .replace(/[^A-Z0-9\s]/g, ' ');

  const rawTokens = preCleaned.split(/\s+/).filter(Boolean);
  const out: string[] = [];

  for (const tok of rawTokens) {
    // Ignore purely numeric tokens (account numbers, dates, refs).
    if (/^\d+$/.test(tok)) continue;

    // Repair OCR digit confusions only if the token has at least 2 letters.
    const letterCount = (tok.match(/[A-Z]/g) ?? []).length;
    let repaired = tok;
    if (letterCount >= 2) {
      repaired = tok.replace(/0/g, 'O').replace(/1/g, 'I').replace(/5/g, 'S');
    }

    const lettersOnly = repaired.replace(/[^A-Z]/g, '');
    if (!lettersOnly) continue;
    if (MALAY_TITLES_AND_PATRONYMICS.has(lettersOnly)) continue;

    const canonical = MALAY_CANONICAL_MAP[lettersOnly] ?? lettersOnly;
    out.push(canonical);
  }

  return out;
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);

  for (let j = 0; j <= b.length; j += 1) prev[j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }

  return prev[b.length];
}

function tokenWeight(token: string): number {
  if (COMMON_MALAY_TOKENS.has(token)) return 0.15;
  return token.length >= 4 ? 1.2 : 1.0;
}

// ============================================================================
// 1. Context-Scored MYR Amount Extraction
// ============================================================================

const NEGATIVE_AMOUNT_LABEL_RE =
  /\b(?:service\s+charge|bank\s+charges?|fee\s*(?:&|and)\s*charges?|sms\s+fee|fees?|charges?|caj|available\s+balance|current\s+balance|ledger\s+balance|account\s+balance|remaining\s+balance|ending\s+balance|new\s+balance|balance|baki|daily\s+limit|transfer\s+limit|limit|cashback|points?)\b/i;

const POSITIVE_AMOUNT_LABEL_RE =
  /\b(?:total\s+amount|transfer\s+amount|amount\s+paid|payment\s+amount|transaction\s+amount|duitnow\s+amount|jumlah(?:\s+bayaran)?|bayaran|amount|total|transfer(?!\s+(?:to|from|date|time|type|mode|status|id|no\.?|ref|reference|details?|successful|failed|receipt)))\b/i;

/** Previous-line positive labels include summary headers and standalone currency markers. */
const POSITIVE_AMOUNT_LABEL_PREV_RE =
  /\b(?:total\s+amount|transfer\s+amount|amount\s+paid|payment\s+amount|transaction\s+amount|duitnow\s+amount|jumlah(?:\s+bayaran)?|bayaran|amount|total|transaction\s+summary|payment\s+summary|transfer\s+summary|transfer\s+details)\b|^\s*(?:R\s*M|MYR)\.?\s*$/i;

const CURRENCY_AMOUNT_RE =
  /(?:^|[^\w])(-?\s*(?:R\s*M\.?|MYR)\s*[:\-]?\s*(\d[\d,\s]*(?:[.,][\dOoIlS]{2})?|[\dOoIlS]{1,3}(?:[,\s][\dOoIlS]{3})*(?:[.,][\dOoIlS]{2})|[\dOoIlS]+(?:[.,][\dOoIlS]{2})?))(?=$|[^\dA-Za-z])/gi;

const BARE_DECIMAL_RE = /(?:^|[:=\s|])(-?\d{1,3}(?:,\d{3})*\.\d{2}|-?\d+\.\d{2})(?=$|[^\d])/g;

/** Repairs common OCR digit confusions ONLY inside currency-prefixed numeric tokens. */
function repairCurrencyNumericOcr(rawNumberPart: string): string {
  return rawNumberPart
    .replace(/[Oo]/g, '0')
    .replace(/[lI]/g, '1')
    .replace(/S/g, '5');
}

function parseRawCurrencyToSen(rawNumberPart: string, allowOcrRepair = false): Sen | null {
  let cleaned = rawNumberPart.trim().replace(/\s+/g, '');
  // Strip leading sign (e.g. eWallet `-RM 300.00` means RM 300.00 transferred).
  cleaned = cleaned.replace(/^[-+]/, '');
  if (allowOcrRepair) {
    cleaned = repairCurrencyNumericOcr(cleaned);
  }

  // Reject tokens that still contain alphabetic chars after repair.
  if (!/^[\d.,]+$/.test(cleaned)) return null;

  // Handle single comma decimal separator (`572,30` -> `572.30`), else strip thousands commas.
  if (/^\d+,\d{2}$/.test(cleaned) && !cleaned.includes('.')) {
    cleaned = cleaned.replace(',', '.');
  } else {
    cleaned = cleaned.replace(/,/g, '');
  }

  try {
    const sen = rmToSen(cleaned);
    // Reject implausible transfer amounts (>= RM 1,000,000.00) or negative values.
    if (sen < 0 || sen >= 100_000_000) return null;
    return sen;
  } catch {
    return null;
  }
}

export function extractAmountCandidates(
  rawText: string,
  expectedDueSen?: Sen,
): {
  amountSen: Sen | null;
  amountConfidence: OcrAmountConfidence;
  candidates: OcrAmountCandidate[];
} {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const candidates: OcrAmountCandidate[] = [];
  const heroMaxLineIndex = Math.max(4, Math.floor(lines.length * 0.35));

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const prevLine = lineIndex > 0 ? lines[lineIndex - 1] : '';
    const segments = line.split(/\s*\|\s*/).filter(Boolean);

    for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
      const segment = segments[segIdx];
      const matchedRanges: Array<[number, number]> = [];

      // Pass 1: Explicit RM / MYR amounts
      CURRENCY_AMOUNT_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = CURRENCY_AMOUNT_RE.exec(segment)) !== null) {
        const fullCurrency = match[1].trim();
        const numericPart = match[2];
        const amountSen = parseRawCurrencyToSen(numericPart, true);
        if (amountSen === null) continue;

        const startIdx = match.index;
        const endIdx = startIdx + match[0].length;
        matchedRanges.push([startIdx, endIdx]);

        const contextSame = `${segment.slice(0, startIdx)} ${segment.slice(endIdx)}`.trim();
        const contextPrev = segIdx > 0 ? segments[segIdx - 1] : prevLine;

        candidates.push(
          scoreAmountCandidate({
            amountSen,
            rawMatch: fullCurrency,
            lineIndex,
            lineText: line,
            segmentText: segment,
            contextSame,
            contextPrev,
            isHeroZone: lineIndex <= heroMaxLineIndex,
          }),
        );
      }

      // Pass 2: Bare decimals (e.g. `Amount (RM): 572.30`, `MYR\n572.90`, `Transaction Summary\n572.90`)
      const prevContext = segIdx > 0 ? segments[segIdx - 1] : prevLine;
      const hasSameLabel =
        POSITIVE_AMOUNT_LABEL_RE.test(segment) || NEGATIVE_AMOUNT_LABEL_RE.test(segment);
      const hasPrevLabel =
        POSITIVE_AMOUNT_LABEL_PREV_RE.test(prevContext) || NEGATIVE_AMOUNT_LABEL_RE.test(prevContext);
      const isHeroStandalone =
        lineIndex <= heroMaxLineIndex && /^\s*(?:MYR|RM)?\s*-?\d{1,3}(?:,\d{3})*\.\d{2}\s*$/i.test(segment);

      if (hasSameLabel || hasPrevLabel || isHeroStandalone) {
        BARE_DECIMAL_RE.lastIndex = 0;
        while ((match = BARE_DECIMAL_RE.exec(segment)) !== null) {
          const numericStr = match[1];
          const startIdx = match.index;
          const endIdx = startIdx + match[0].length;

          const overlapsExplicit = matchedRanges.some(([s, e]) => startIdx < e && endIdx > s);
          if (overlapsExplicit) continue;

          const amountSen = parseRawCurrencyToSen(numericStr, false);
          if (amountSen === null) continue;

          const contextSame = `${segment.slice(0, startIdx)} ${segment.slice(endIdx)}`.trim();

          candidates.push(
            scoreAmountCandidate({
              amountSen,
              rawMatch: numericStr,
              lineIndex,
              lineText: line,
              segmentText: segment,
              contextSame,
              contextPrev: prevContext,
              isHeroZone: lineIndex <= heroMaxLineIndex,
            }),
          );
        }
      }
    }
  }

  const eligible = candidates.filter((c) => !c.excluded && c.amountSen > 0);
  if (eligible.length === 0) {
    return {
      amountSen: null,
      amountConfidence: 'none',
      candidates,
    };
  }

  // Group best base score per distinct amountSen so duplicate displays of the same transfer amount
  // (e.g. hero banner RM 572.30 + Transfer Amount RM 572.30) reinforce rather than compete.
  const bestScoreByAmount = new Map<Sen, number>();
  for (const cand of eligible) {
    const prev = bestScoreByAmount.get(cand.amountSen);
    if (prev === undefined || cand.score > prev) {
      bestScoreByAmount.set(cand.amountSen, cand.score);
    }
  }

  let maxBaseScore = -Infinity;
  for (const score of bestScoreByAmount.values()) {
    if (score > maxBaseScore) maxBaseScore = score;
  }

  const topTiedAmounts = [...bestScoreByAmount.entries()]
    .filter(([, score]) => maxBaseScore - score <= 5)
    .map(([amt]) => amt);

  // +15 tie-breaker ONLY when >= 2 distinct non-excluded amounts tie at the top.
  if (
    topTiedAmounts.length >= 2 &&
    typeof expectedDueSen === 'number' &&
    expectedDueSen > 0 &&
    topTiedAmounts.includes(expectedDueSen)
  ) {
    for (const cand of eligible) {
      if (cand.amountSen === expectedDueSen && maxBaseScore - cand.score <= 5) {
        cand.score += 15;
        cand.reasons.push('expected_due_tiebreaker:+15');
      }
    }
    bestScoreByAmount.set(expectedDueSen, (bestScoreByAmount.get(expectedDueSen) ?? 0) + 15);
  }

  const rankedAmounts = [...bestScoreByAmount.entries()].sort((a, b) => b[1] - a[1]);
  const [winningAmount, winningScore] = rankedAmounts[0];
  const runnerUpScore = rankedAmounts.length > 1 ? rankedAmounts[1][1] : -Infinity;
  const gap = winningScore - runnerUpScore;

  let amountConfidence: OcrAmountConfidence;
  if (winningScore >= 40 && gap >= 15) {
    amountConfidence = 'high';
  } else if (winningScore >= 10 && gap >= 10) {
    amountConfidence = 'medium';
  } else {
    amountConfidence = 'low';
  }

  return {
    amountSen: winningAmount,
    amountConfidence,
    candidates: [...candidates].sort((a, b) => b.score - a.score),
  };
}

function scoreAmountCandidate(params: {
  amountSen: Sen;
  rawMatch: string;
  lineIndex: number;
  lineText: string;
  segmentText: string;
  contextSame: string;
  contextPrev: string;
  isHeroZone: boolean;
}): OcrAmountCandidate {
  const {
    amountSen,
    rawMatch,
    lineIndex,
    lineText,
    segmentText,
    contextSame,
    contextPrev,
    isHeroZone,
  } = params;

  let score = 0;
  let excluded = false;
  const reasons: string[] = [];

  const sameHasNeg = NEGATIVE_AMOUNT_LABEL_RE.test(contextSame);
  const sameHasPos = POSITIVE_AMOUNT_LABEL_RE.test(contextSame);
  const prevHasNeg = NEGATIVE_AMOUNT_LABEL_RE.test(contextPrev);
  const prevHasPos = POSITIVE_AMOUNT_LABEL_PREV_RE.test(contextPrev);

  const sameTextBare = contextSame.replace(/[:|()\-–—\s]/g, '').length <= 3;

  if (sameHasNeg) {
    score -= 80;
    excluded = true;
    reasons.push('distractor_label_same_line:-80');
  } else if (!sameHasPos && sameTextBare && prevHasNeg) {
    score -= 80;
    excluded = true;
    reasons.push('distractor_label_prev_line:-80');
  }

  if (amountSen === 0) {
    score -= 60;
    excluded = true;
    reasons.push('zero_amount:-60');
  }

  if (!excluded) {
    if (sameHasPos) {
      score += 50;
      reasons.push('amount_label_same_line:+50');
    } else if (sameTextBare && prevHasPos) {
      score += 50;
      reasons.push('amount_label_prev_line:+50');
    }

    const compactLen = segmentText.replace(/\s+/g, '').length;
    if (isHeroZone && sameTextBare && compactLen <= 20) {
      score += 10;
      reasons.push('hero_banner:+10');
    }
  }

  return {
    amountSen,
    rawMatch,
    lineIndex,
    lineText,
    score,
    reasons,
    excluded,
  };
}

// ============================================================================
// 2. Transaction Status Detection
// ============================================================================

const FAILURE_STATUS_RE =
  /\b(unsuccessful|failed|declined|rejected|pending|processing|scheduled|cancelled|canceled|gagal|tidak\s+berjaya|menunggu|dibatalkan|expired)\b/gi;

const SUCCESS_STATUS_RE =
  /\b(successfu[l1i]|succesful|success|comp[l1]eted|accepted(?:\s+for\s+processing)?|approved|transferred|transaksi\s+berjaya|berjaya|selesai)\b/gi;

export function detectTransactionStatus(rawText: string): {
  transactionStatus: OcrTransactionStatus;
  statusKeywordsMatched: string[];
} {
  const failureMatches = new Set<string>();
  FAILURE_STATUS_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FAILURE_STATUS_RE.exec(rawText)) !== null) {
    // Ignore explicit negations like "Scheduled: No" or "Non-scheduled".
    const after = rawText.slice(match.index + match[0].length, match.index + match[0].length + 12);
    const before = rawText.slice(Math.max(0, match.index - 5), match.index);
    if (/^scheduled$/i.test(match[0]) && (/^\s*[:|-]?\s*no\b/i.test(after) || /non-$/i.test(before))) {
      continue;
    }
    const beforeLong = rawText.slice(Math.max(0, match.index - 24), match.index);
    if (/^processing$/i.test(match[0]) && /accepted\s+for\s+$/i.test(beforeLong)) {
      continue;
    }
    failureMatches.add(match[1].toLowerCase());
  }

  if (failureMatches.size > 0) {
    return {
      transactionStatus: 'FAILED_OR_PENDING',
      statusKeywordsMatched: [...failureMatches],
    };
  }

  const successMatches = new Set<string>();
  SUCCESS_STATUS_RE.lastIndex = 0;
  while ((match = SUCCESS_STATUS_RE.exec(rawText)) !== null) {
    successMatches.add(match[1].toLowerCase());
  }

  if (successMatches.size > 0) {
    return {
      transactionStatus: 'SUCCESS',
      statusKeywordsMatched: [...successMatches],
    };
  }

  return {
    transactionStatus: 'UNKNOWN',
    statusKeywordsMatched: [],
  };
}

// ============================================================================
// 3. Payee Fuzzy & Truncation-Aware Matching (Malaysian Names)
// ============================================================================

export interface PayeeComparisonResult {
  status: OcrPayeeMatchStatus;
  score: number;
}

/**
 * Extracts the given-name substring before a Malaysian patronymic separator
 * (`BIN`, `BINTI`, `BTE`, `BT`, `A/L`, `A/P`, `S/O`, `D/O`, `ANAK`, `AK`).
 */
function splitBeforePatronymic(raw: string): string | null {
  if (!raw) return null;
  const upper = raw.toUpperCase();
  const match = upper.match(/\b(?:BIN|BINTI|BTE|BT|A\/L|A\/P|S\/O|D\/O|ANAK|AK)\b/);
  if (!match || match.index === undefined) return null;
  const prefix = raw.slice(0, match.index).trim();
  return (prefix.match(/[A-Za-z]/g) ?? []).length >= 2 ? prefix : null;
}

function comparePayeeTokens(candidateRaw: string, expectedRaw: string): PayeeComparisonResult {
  const candTokens = normalizeMalayName(candidateRaw);
  const targetTokens = normalizeMalayName(expectedRaw);

  if (candTokens.length === 0 || targetTokens.length === 0) {
    return { status: 'NOT_FOUND', score: 0 };
  }

  const targetWeights = targetTokens.map(tokenWeight);
  const totalTargetWeight = targetWeights.reduce((sum, w) => sum + w, 0);
  const targetDistinctiveIndices = targetTokens
    .map((tok, idx) => (!COMMON_MALAY_TOKENS.has(tok) ? idx : -1))
    .filter((idx) => idx >= 0);

  const usedTargetIndices = new Set<number>();
  let matchedWeight = 0;
  let matchedDistinctive = 0;
  let truncatedDistinctive = 0;
  let hadTruncation = false;
  let hadFuzzy = false;
  let conflictingDistinctive = 0;
  let maxMatchedTargetIndex = -1;
  let truncatedTokenLength = 0;

  for (let cIdx = 0; cIdx < candTokens.length; cIdx += 1) {
    const cTok = candTokens[cIdx];
    const isLastCand = cIdx === candTokens.length - 1;

    // 1. Exact token match
    const exactIdx = targetTokens.findIndex(
      (tTok, tIdx) => !usedTargetIndices.has(tIdx) && tTok === cTok,
    );
    if (exactIdx >= 0) {
      usedTargetIndices.add(exactIdx);
      matchedWeight += targetWeights[exactIdx];
      if (!COMMON_MALAY_TOKENS.has(targetTokens[exactIdx])) {
        matchedDistinctive += 1;
      }
      if (exactIdx > maxMatchedTargetIndex) maxMatchedTargetIndex = exactIdx;
      continue;
    }

    // 2. Truncation prefix match on the trailing token (e.g. "MUHAMMAD ARYAN A" -> "A" prefixes "AARES")
    if (isLastCand) {
      const nextExpectedIdx = maxMatchedTargetIndex + 1;
      const prefixIdx = targetTokens.findIndex(
        (tTok, tIdx) =>
          !usedTargetIndices.has(tIdx) &&
          tIdx >= nextExpectedIdx &&
          cTok.length < tTok.length &&
          tTok.startsWith(cTok),
      );
      if (prefixIdx >= 0) {
        usedTargetIndices.add(prefixIdx);
        const factor = cTok.length >= 2 ? 0.75 : 0.55;
        matchedWeight += targetWeights[prefixIdx] * factor;
        hadTruncation = true;
        truncatedTokenLength = cTok.length;
        if (!COMMON_MALAY_TOKENS.has(targetTokens[prefixIdx])) {
          truncatedDistinctive += 1;
        }
        continue;
      }
    }

    // 3. OCR single/double-edit Levenshtein match (for distinctive/longer tokens)
    let bestFuzzyIdx = -1;
    let bestFuzzyDist = Infinity;
    for (let tIdx = 0; tIdx < targetTokens.length; tIdx += 1) {
      if (usedTargetIndices.has(tIdx)) continue;
      const tTok = targetTokens[tIdx];
      const maxDist = Math.max(cTok.length, tTok.length) >= 7 ? 2 : cTok.length >= 4 && tTok.length >= 4 ? 1 : 0;
      if (maxDist === 0) continue;
      const dist = levenshteinDistance(cTok, tTok);
      if (dist <= maxDist && dist < bestFuzzyDist) {
        bestFuzzyDist = dist;
        bestFuzzyIdx = tIdx;
      }
    }

    if (bestFuzzyIdx >= 0) {
      usedTargetIndices.add(bestFuzzyIdx);
      matchedWeight += targetWeights[bestFuzzyIdx] * 0.85;
      hadFuzzy = true;
      if (!COMMON_MALAY_TOKENS.has(targetTokens[bestFuzzyIdx])) {
        matchedDistinctive += 1;
      }
      if (bestFuzzyIdx > maxMatchedTargetIndex) maxMatchedTargetIndex = bestFuzzyIdx;
      continue;
    }

    // 4. Unmatched token: if non-common and length >= 2, it actively conflicts (e.g. HAKIM).
    if (!COMMON_MALAY_TOKENS.has(cTok) && cTok.length >= 2) {
      conflictingDistinctive += 1;
    }
  }

  const rawScore = totalTargetWeight > 0 ? Math.min(1, matchedWeight / totalTargetWeight) : 0;
  const roundedScore = Math.round(rawScore * 1000) / 1000;

  if (targetDistinctiveIndices.length > 0) {
    if (matchedDistinctive === 0 && truncatedDistinctive === 0) {
      return { status: 'MISMATCH', score: roundedScore };
    }

    if (conflictingDistinctive > 0) {
      return { status: 'MISMATCH', score: Math.round(roundedScore * 0.5 * 1000) / 1000 };
    }

    if (
      matchedDistinctive === targetDistinctiveIndices.length &&
      !hadTruncation &&
      !hadFuzzy
    ) {
      return { status: 'MATCH', score: roundedScore };
    }

    if (
      matchedDistinctive >= 2 &&
      rawScore >= 0.85 &&
      !hadTruncation &&
      !hadFuzzy
    ) {
      return { status: 'MATCH', score: roundedScore };
    }

    if (matchedDistinctive >= 1 && (hadTruncation || hadFuzzy)) {
      return { status: 'PARTIAL_TRUNCATED', score: roundedScore };
    }

    // Single distinctive token matched (e.g. just "MUHAMMAD ARYAN" when expected is "MUHAMMAD ARYAN AARES")
    if (matchedDistinctive >= 1) {
      return { status: 'PARTIAL_TRUNCATED', score: roundedScore };
    }

    // Truncated mid-first-distinctive word (e.g. "MUHAMMAD ARYA")
    if (truncatedDistinctive >= 1 && truncatedTokenLength >= 3) {
      return { status: 'PARTIAL_TRUNCATED', score: roundedScore };
    }

    return { status: 'MISMATCH', score: roundedScore };
  }

  // Edge case: expected name consists solely of common tokens.
  if (conflictingDistinctive === 0 && rawScore >= 0.9 && !hadTruncation && !hadFuzzy) {
    return { status: 'MATCH', score: roundedScore };
  }
  if (conflictingDistinctive === 0 && rawScore >= 0.5) {
    return { status: 'PARTIAL_TRUNCATED', score: roundedScore };
  }
  return { status: 'MISMATCH', score: roundedScore };
}

/**
 * Compares an extracted receipt payee string against an expected Malaysian payee name.
 * - Distinctiveness-weighted: common Malay tokens (`MUHAMMAD`, `ABDUL`, `NUR`, etc.)
 *   have low weight so `"MUHAMMAD HAKIM"` returns `MISMATCH`, NEVER `MATCH`.
 * - Truncation-aware: bank character cutoffs like `"MUHAMMAD ARYAN A"` return `PARTIAL_TRUNCATED`.
 * - Patronymic-aware: `"MUHAMMAD ARYAN AARES BIN MUHAMMAD FAREZ"` matches `"Muhammad Aryan Aares"`
 *   when the expected name omits the father's name.
 */
export function comparePayeeNames(candidateRaw: string, expectedRaw: string): PayeeComparisonResult {
  const fullRes = comparePayeeTokens(candidateRaw, expectedRaw);
  if (fullRes.status === 'MATCH') {
    return fullRes;
  }

  // If the receipt includes BIN/BINTI/A/L/A/P + father's name while expected omits it,
  // check the given-name prefix before the patronymic separator.
  if (!splitBeforePatronymic(expectedRaw)) {
    const candPrefix = splitBeforePatronymic(candidateRaw);
    if (candPrefix) {
      const prefixRes = comparePayeeTokens(candPrefix, expectedRaw);
      if (
        prefixRes.status === 'MATCH' ||
        (rankStatus(prefixRes.status) > rankStatus(fullRes.status) &&
          prefixRes.status === 'PARTIAL_TRUNCATED')
      ) {
        return prefixRes;
      }
    }
  }

  return fullRes;
}

const PAYEE_LABEL_WORDS =
  "(?:beneficiary(?:'s)?\\s+name|beneficiary|recipient(?:'s)?\\s+name|recipient(?:'s)?\\s+duitnow\\s+id\\/account|recipient|receiver(?:'s)?\\s+name|receiver|transfer\\s+to|credit(?:ed)?\\s+to|paid\\s+to|pay\\s+to|duitnow\\s+to|payee\\s+name|payee|to\\s+account\\s+name|account\\s+holder(?:\\s+name)?|account\\s+name|nama\\s+penerima|penerima|kepada|to)";

const PAYEE_LABEL_RE = new RegExp(`^${PAYEE_LABEL_WORDS}\\s*(?:[:|>-]\\s*|\\s+)(.+)$`, 'i');

const PAYEE_LABEL_PREFIX_RE = new RegExp(`^${PAYEE_LABEL_WORDS}\\s*(?:[:|>-]\\s*|\\s+)`, 'i');

const PAYEE_LABEL_ALONE_RE = new RegExp(`^${PAYEE_LABEL_WORDS}\\s*[:|>-]?$`, 'i');

const NON_PAYEE_LABEL_RE =
  /^(?:recipient(?:'s)?\s+(?:bank|ref(?:erence)?|account\s+no\.?|account\s+number|id|mobile|phone)|beneficiary\s+(?:bank|ref(?:erence)?|account\s+no\.?)|transfer\s+to\s+bank|to\s+(?:bank|account\s+no\.?)|to\s+account\s+number)/i;

const SINGLE_SPACE_PROSE_GUARD_RE =
  /^(?:be|have|do|ensure|view|check|avoid|make|confirm|protect|keep|note|see|get|receive|the|a|an|this|that|your|our|my|any|all|account\s+no\.?|bank|print|download|save|share)\b/i;

function isPlausiblePayeeValueAfterSingleSpace(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (SINGLE_SPACE_PROSE_GUARD_RE.test(trimmed)) return false;
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length > 8) return false;
  return true;
}

function cleanPayeeCandidateValue(value: string): string | null {
  let v = value.trim();
  if (!v) return null;

  // Strip leading label prefix (e.g. `To MUHAMMAD ARYAN AARES BIN` -> `MUHAMMAD ARYAN AARES BIN`)
  const stripped = v.replace(PAYEE_LABEL_PREFIX_RE, '').trim();
  if (stripped && stripped !== v && isPlausiblePayeeValueAfterSingleSpace(stripped)) {
    v = stripped;
  }

  // Handle Public Bank format `<accountDigits>/<PAYEE NAME>`
  const slashMatch = v.match(/^\d{6,20}\s*\/\s*(.+)$/);
  if (slashMatch) {
    v = slashMatch[1].trim();
  }

  // Strip trailing masked account or bank suffix separated by pipe or bullet
  v = v.split(/\s*\|\s*/)[0].trim();

  // Must contain at least 2 alphabetic characters and not be a bank/currency/status-only line
  if ((v.match(/[A-Za-z]/g) ?? []).length < 2) return null;
  if (/^(?:RM|MYR)\s*[\d,.]+$/i.test(v)) return null;
  if (/^\d[\d\s\-*xX•]+$/.test(v)) return null;

  return v;
}

function detectAccountLast4(rawText: string, last4: string | undefined): boolean {
  if (!last4) return false;
  const digits = last4.replace(/\D/g, '');
  if (digits.length !== 4) return false;

  const escaped = digits.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Matches masked accounts (****1234, xxxx 1234, ••••1234) or full 8–16 digit accounts ending in last4.
  const maskedRe = new RegExp(`(?:[xX*•]{2,}|\\.{3,})\\s*${escaped}(?!\\d)`);
  const fullAcctRe = new RegExp(`(?<!\\d)\\d{4,12}${escaped}(?!\\d)`);

  return maskedRe.test(rawText) || fullAcctRe.test(rawText);
}

function rankStatus(status: OcrPayeeMatchStatus): number {
  switch (status) {
    case 'MATCH':
      return 3;
    case 'PARTIAL_TRUNCATED':
      return 2;
    case 'MISMATCH':
      return 1;
    case 'NOT_FOUND':
      return 0;
  }
}

export function extractAndMatchPayee(
  rawText: string,
  expectedPayeeName: string,
  payeeAliases: readonly string[] = [],
  bankAccountLast4?: string,
): {
  payeeNameExtracted: string | null;
  payeeMatchStatus: OcrPayeeMatchStatus;
  payeeMatchScore: number;
  payeeMatchedVia: 'name' | 'alias' | 'account_last4' | 'none';
} {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const labeledCandidates: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (NON_PAYEE_LABEL_RE.test(line)) continue;

    // Check pipe-delimited row like `Recipient Name | MUHAMMAD ARYAN AARES`
    const pipeParts = line.split(/\s*\|\s*/);
    if (pipeParts.length >= 2 && PAYEE_LABEL_ALONE_RE.test(pipeParts[0]) && !NON_PAYEE_LABEL_RE.test(pipeParts[0])) {
      const cleaned = cleanPayeeCandidateValue(pipeParts.slice(1).join(' | '));
      if (cleaned) {
        labeledCandidates.push(cleaned);
        continue;
      }
    }

    const inlineMatch = line.match(PAYEE_LABEL_RE);
    if (inlineMatch) {
      const rawVal = inlineMatch[1];
      if (!/[:|>-]/.test(line.slice(0, line.length - rawVal.length)) && !isPlausiblePayeeValueAfterSingleSpace(rawVal)) {
        continue;
      }
      const cleaned = cleanPayeeCandidateValue(rawVal);
      if (cleaned) {
        labeledCandidates.push(cleaned);
        continue;
      }
    }

    if (PAYEE_LABEL_ALONE_RE.test(line) && i + 1 < lines.length) {
      // Look up to 2 lines below in case account number sits between label and name.
      for (let look = 1; look <= 2 && i + look < lines.length; look += 1) {
        const nextVal = cleanPayeeCandidateValue(lines[i + look]);
        if (nextVal && !PAYEE_LABEL_ALONE_RE.test(nextVal) && !NON_PAYEE_LABEL_RE.test(nextVal)) {
          labeledCandidates.push(nextVal);
          break;
        }
      }
    }
  }

  const evaluateCandidate = (cand: string) => {
    let best = {
      status: 'NOT_FOUND' as OcrPayeeMatchStatus,
      score: 0,
      via: 'none' as 'name' | 'alias' | 'none',
    };

    const primaryRes = comparePayeeNames(cand, expectedPayeeName);
    best = {
      status: primaryRes.status,
      score: primaryRes.score,
      via: primaryRes.status === 'MATCH' || primaryRes.status === 'PARTIAL_TRUNCATED' ? 'name' : 'none',
    };

    for (const alias of payeeAliases) {
      if (!alias.trim()) continue;
      const aliasRes = comparePayeeNames(cand, alias);
      if (
        rankStatus(aliasRes.status) > rankStatus(best.status) ||
        (rankStatus(aliasRes.status) === rankStatus(best.status) && aliasRes.score > best.score)
      ) {
        best = {
          status: aliasRes.status,
          score: aliasRes.score,
          via: aliasRes.status === 'MATCH' || aliasRes.status === 'PARTIAL_TRUNCATED' ? 'alias' : 'none',
        };
      }
    }

    return best;
  };

  let bestExtracted: string | null = null;
  let bestStatus: OcrPayeeMatchStatus = 'NOT_FOUND';
  let bestScore = 0;
  let bestVia: 'name' | 'alias' | 'account_last4' | 'none' = 'none';

  if (labeledCandidates.length > 0) {
    for (const cand of labeledCandidates) {
      const evalRes = evaluateCandidate(cand);
      if (
        bestExtracted === null ||
        rankStatus(evalRes.status) > rankStatus(bestStatus) ||
        (rankStatus(evalRes.status) === rankStatus(bestStatus) && evalRes.score > bestScore)
      ) {
        bestExtracted = cand;
        bestStatus = evalRes.status;
        bestScore = evalRes.score;
        bestVia = evalRes.via;
      }
    }
  }

  // Fallback full-text line scan when no labeled candidate matched (e.g. TNG/MAE unlabeled screens).
  if (bestStatus !== 'MATCH') {
    for (const line of lines) {
      const segments = line.split(/\s*\|\s*/);
      for (const seg of segments) {
        const cleaned = cleanPayeeCandidateValue(seg);
        if (!cleaned) continue;
        const evalRes = evaluateCandidate(cleaned);
        if (
          (evalRes.status === 'MATCH' || evalRes.status === 'PARTIAL_TRUNCATED') &&
          (rankStatus(evalRes.status) > rankStatus(bestStatus) ||
            (rankStatus(evalRes.status) === rankStatus(bestStatus) && evalRes.score > bestScore))
        ) {
          bestExtracted = cleaned;
          bestStatus = evalRes.status;
          bestScore = evalRes.score;
          bestVia = evalRes.via;
        }
      }
    }
  }

  // Optional account last-4 boost/fallback.
  const acctLast4Matched = detectAccountLast4(rawText, bankAccountLast4);
  if (acctLast4Matched) {
    if (bestStatus === 'PARTIAL_TRUNCATED') {
      bestStatus = 'MATCH';
      bestScore = Math.max(bestScore, 0.9);
      bestVia = 'account_last4';
    } else if (bestStatus === 'NOT_FOUND') {
      bestStatus = 'PARTIAL_TRUNCATED';
      bestScore = 0.6;
      bestVia = 'account_last4';
    }
  }

  return {
    payeeNameExtracted: bestExtracted,
    payeeMatchStatus: bestStatus,
    payeeMatchScore: bestScore,
    payeeMatchedVia: bestVia,
  };
}

// ============================================================================
// 4. Bank Detection
// ============================================================================

const RECIPIENT_BANK_LABEL_RE =
  /(?:recipient(?:'s)?\s+bank|beneficiary(?:'s)?\s+bank|receiving\s+bank|destination\s+bank|to\s+bank|bank\s+penerima|bank\s+name)/i;

function canonicalizeBankName(input: string | null | undefined): string | null {
  if (!input) return null;
  for (const rule of BANK_RULES) {
    if (rule.canonical.toLowerCase() === input.trim().toLowerCase()) {
      return rule.canonical;
    }
    if (rule.patterns.some((p) => p.test(input))) {
      return rule.canonical;
    }
  }
  return input.trim() || null;
}

function findBanksInText(text: string): string[] {
  const found: string[] = [];
  for (const rule of BANK_RULES) {
    if (rule.patterns.some((p) => p.test(text))) {
      found.push(rule.canonical);
    }
  }
  return found;
}

export function detectBankInfo(
  rawText: string,
  expectedBankName?: string,
): { detectedBank: string | null; bankMatched: boolean | null } {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const canonicalExpected = canonicalizeBankName(expectedBankName);

  // 1. Prioritize explicit Recipient/Receiving Bank line (critical when paying from Maybank -> CIMB).
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (RECIPIENT_BANK_LABEL_RE.test(line)) {
      const sameLineBanks = findBanksInText(line).filter((b) => b !== 'DuitNow');
      if (sameLineBanks.length > 0) {
        const chosen = sameLineBanks[0];
        return {
          detectedBank: chosen,
          bankMatched: canonicalExpected ? chosen.toLowerCase() === canonicalExpected.toLowerCase() : null,
        };
      }
      if (i + 1 < lines.length) {
        const nextLineBanks = findBanksInText(lines[i + 1]).filter((b) => b !== 'DuitNow');
        if (nextLineBanks.length > 0) {
          const chosen = nextLineBanks[0];
          return {
            detectedBank: chosen,
            bankMatched: canonicalExpected
              ? chosen.toLowerCase() === canonicalExpected.toLowerCase()
              : null,
          };
        }
      }
    }
  }

  // 2. Fallback: scan entire receipt text.
  const allBanks = findBanksInText(rawText);
  if (allBanks.length === 0) {
    return { detectedBank: null, bankMatched: null };
  }

  if (canonicalExpected) {
    const matchedExpected = allBanks.find(
      (b) => b.toLowerCase() === canonicalExpected.toLowerCase(),
    );
    if (matchedExpected) {
      return { detectedBank: matchedExpected, bankMatched: true };
    }
  }

  const specificBank = allBanks.find((b) => b !== 'DuitNow') ?? allBanks[0];
  return {
    detectedBank: specificBank,
    bankMatched: canonicalExpected
      ? specificBank.toLowerCase() === canonicalExpected.toLowerCase()
      : null,
  };
}

// ============================================================================
// 5. Reference ID & Malaysian Date Extraction
// ============================================================================

const REF_LABEL_INLINE_RE =
  /(?:octo\s+ref(?:erence)?(?:\s*(?:id|no\.?|number))?|bank\s+ref(?:erence)?(?:\s*(?:id|no\.?|number))?|duitnow\s+ref(?:erence)?(?:\s*(?:id|no\.?|number))?|reference\s*(?:id|no\.?|number)|ref(?:erence)?\s*(?:id|no\.?|#)|transaction\s*(?:id|no\.?|ref(?:erence)?)|receipt\s*(?:no\.?|id)|no\.?\s*rujukan|rujukan)\s*(?:[:|#-]\s*|\s+)([A-Z0-9][A-Z0-9\-/]{5,35})\b/i;

const REF_LABEL_ALONE_RE =
  /^(?:octo\s+ref(?:erence)?(?:\s*(?:id|no\.?|number))?|bank\s+ref(?:erence)?(?:\s*(?:id|no\.?|number))?|duitnow\s+ref(?:erence)?(?:\s*(?:id|no\.?|number))?|reference\s*(?:id|no\.?|number)|ref(?:erence)?\s*(?:id|no\.?|#)|transaction\s*(?:id|no\.?|ref(?:erence)?)|receipt\s*(?:no\.?|id)|no\.?\s*rujukan|rujukan)\s*[:|#-]?\s*$/i;

const ISO_BIC_REF_RE = /\b(\d{8}[A-Z]{6,10}[A-Z0-9]{6,22})\b/;
const RPP_REF_RE = /\b(RPP\d{12,24})\b/i;
const MAYBANK_M_REF_RE = /\b(\d{8,12}M)\b/;

export function extractReferenceId(rawText: string): {
  referenceId: string | null;
  normalizedReferenceId: string | null;
} {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    // Pipe-delimited PDF row: `Reference No. | 20261203CIBBMYKL010ORM48291042`
    const pipeParts = line.split(/\s*\|\s*/);
    if (pipeParts.length >= 2 && REF_LABEL_ALONE_RE.test(pipeParts[0])) {
      const candidate = pipeParts[1].trim().split(/\s+/)[0];
      if (candidate && /\d/.test(candidate) && normalizeReferenceId(candidate)) {
        return {
          referenceId: candidate,
          normalizedReferenceId: normalizeReferenceId(candidate),
        };
      }
    }

    const inlineMatch = line.match(REF_LABEL_INLINE_RE);
    if (inlineMatch) {
      const candidate = inlineMatch[1].trim();
      if (/\d/.test(candidate) && normalizeReferenceId(candidate)) {
        return {
          referenceId: candidate,
          normalizedReferenceId: normalizeReferenceId(candidate),
        };
      }
    }

    if (REF_LABEL_ALONE_RE.test(line) && i + 1 < lines.length) {
      const nextToken = lines[i + 1].trim().split(/\s+/)[0];
      if (
        nextToken &&
        /^[A-Z0-9][A-Z0-9\-/]{5,35}$/i.test(nextToken) &&
        /\d/.test(nextToken) &&
        normalizeReferenceId(nextToken)
      ) {
        return {
          referenceId: nextToken,
          normalizedReferenceId: normalizeReferenceId(nextToken),
        };
      }
    }
  }

  // Unlabeled Malaysian bank reference patterns.
  for (const pattern of [ISO_BIC_REF_RE, RPP_REF_RE, MAYBANK_M_REF_RE]) {
    const match = rawText.match(pattern);
    if (match) {
      return {
        referenceId: match[1],
        normalizedReferenceId: normalizeReferenceId(match[1]),
      };
    }
  }

  return { referenceId: null, normalizedReferenceId: null };
}

function toValidIsoDate(year: number, month: number, day: number): string | null {
  if (year < 2020 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function normalizeOcrDateText(rawText: string): string {
  return rawText
    .replace(/(\b\d{1,2})\s*[)1lI]an\b/gi, '$1 Jan')
    .replace(/(\b\d{1,2})\s*Ju[1lI]\b/gi, '$1 Jul')
    .replace(/(\b\d{1,2})\s*0ct\b/gi, '$1 Oct')
    .replace(/(\b\d{1,2})([A-Za-z]{3,9})[\s,\-/]*(20\d{2})\b/g, '$1 $2 $3');
}

export function extractMalaysianDate(rawText: string): {
  transactionDateIso: string | null;
  transactionDateRaw: string | null;
} {
  const normalized = normalizeOcrDateText(rawText);

  // 1. DD MMM YYYY or DD-MMM-YYYY or DD MMMM YYYY (English & Malay month names)
  const namedMonthRe =
    /\b(\d{1,2})[\s\-/](Jan(?:uary|uari)?|Feb(?:ruary|ruari)?|Mar(?:ch)?|Mac|Apr(?:il)?|May|Mei|Jun(?:e)?|Jul(?:y|ai)?|Aug(?:ust)?|Ogo(?:s)?|Sept?|September|Oct(?:ober)?|Okt(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|Dis(?:ember)?)[,\s\-/]+(20\d{2})\b/i;
  const namedMatch = normalized.match(namedMonthRe);
  if (namedMatch) {
    const day = Number.parseInt(namedMatch[1], 10);
    const month = MONTH_MAP[namedMatch[2].toLowerCase()];
    const year = Number.parseInt(namedMatch[3], 10);
    const iso = month ? toValidIsoDate(year, month, day) : null;
    if (iso) {
      return { transactionDateIso: iso, transactionDateRaw: namedMatch[0] };
    }
  }

  // 2. ISO YYYY-MM-DD
  const isoRe = /\b(20\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])\b/;
  const isoMatch = normalized.match(isoRe);
  if (isoMatch) {
    const year = Number.parseInt(isoMatch[1], 10);
    const month = Number.parseInt(isoMatch[2], 10);
    const day = Number.parseInt(isoMatch[3], 10);
    const iso = toValidIsoDate(year, month, day);
    if (iso) {
      return { transactionDateIso: iso, transactionDateRaw: isoMatch[0] };
    }
  }

  // 3. Malaysian day-first DD/MM/YYYY, DD-MM-YYYY, or DD.MM.YYYY
  const dmyRe = /\b(0?[1-9]|[12]\d|3[01])[/\-.](0?[1-9]|1[0-2])[/\-.](20\d{2})\b/;
  const dmyMatch = normalized.match(dmyRe);
  if (dmyMatch) {
    const day = Number.parseInt(dmyMatch[1], 10);
    const month = Number.parseInt(dmyMatch[2], 10);
    const year = Number.parseInt(dmyMatch[3], 10);
    const iso = toValidIsoDate(year, month, day);
    if (iso) {
      return { transactionDateIso: iso, transactionDateRaw: dmyMatch[0] };
    }
  }

  return { transactionDateIso: null, transactionDateRaw: null };
}

// ============================================================================
// 6. Duplicate Detection Helper
// ============================================================================

/**
 * Checks whether a receipt matches any non-rejected prior submission by exact `fileSha256`
 * OR normalized `referenceId`. Rejected submissions are ignored so tenants can re-upload cleanly.
 */
export function detectDuplicateSubmission(
  input: {
    fileSha256?: string | null;
    referenceId?: string | null;
  },
  existingSubmissions: readonly DuplicateCheckRecord[],
  excludeSubmissionId?: string,
): OcrDuplicateMatch {
  const targetHash = input.fileSha256?.trim().toLowerCase() || null;
  const targetRef = normalizeReferenceId(input.referenceId);

  if (!targetHash && !targetRef) {
    return { isDuplicate: false, matchType: 'NONE' };
  }

  let hashMatch: DuplicateCheckRecord | null = null;
  let refMatch: DuplicateCheckRecord | null = null;

  for (const sub of existingSubmissions) {
    if (sub.status === 'REJECTED') continue;
    if (excludeSubmissionId && sub.id === excludeSubmissionId) continue;

    const subHash = sub.fileSha256?.trim().toLowerCase() || null;
    const subRef =
      sub.ocrResult?.normalizedReferenceId ||
      normalizeReferenceId(sub.referenceId ?? sub.ocrResult?.referenceId);

    const matchesHash = Boolean(targetHash && subHash && targetHash === subHash);
    const matchesRef = Boolean(targetRef && subRef && targetRef === subRef);

    if (matchesHash && matchesRef) {
      return {
        isDuplicate: true,
        matchType: 'BOTH',
        matchedSubmissionId: sub.id,
        matchedCycleId: sub.cycleId ?? null,
        matchedTenantName: sub.tenantName ?? null,
        matchedSubmittedAt: sub.submittedAt ?? null,
      };
    }

    if (matchesHash && !hashMatch) hashMatch = sub;
    if (matchesRef && !refMatch) refMatch = sub;
  }

  if (hashMatch && refMatch) {
    return {
      isDuplicate: true,
      matchType: 'BOTH',
      matchedSubmissionId: hashMatch.id,
      matchedCycleId: hashMatch.cycleId ?? null,
      matchedTenantName: hashMatch.tenantName ?? null,
      matchedSubmittedAt: hashMatch.submittedAt ?? null,
    };
  }

  if (hashMatch) {
    return {
      isDuplicate: true,
      matchType: 'FILE_HASH',
      matchedSubmissionId: hashMatch.id,
      matchedCycleId: hashMatch.cycleId ?? null,
      matchedTenantName: hashMatch.tenantName ?? null,
      matchedSubmittedAt: hashMatch.submittedAt ?? null,
    };
  }

  if (refMatch) {
    return {
      isDuplicate: true,
      matchType: 'REFERENCE_ID',
      matchedSubmissionId: refMatch.id,
      matchedCycleId: refMatch.cycleId ?? null,
      matchedTenantName: refMatch.tenantName ?? null,
      matchedSubmittedAt: refMatch.submittedAt ?? null,
    };
  }

  return { isDuplicate: false, matchType: 'NONE' };
}

// ============================================================================
// 7. Full Receipt Text Parser & Verification Summary Builder
// ============================================================================

export function parseReceiptText(rawText: string, config: ReceiptParseConfig): OcrParsedReceipt {
  const { amountSen, amountConfidence, candidates } = extractAmountCandidates(
    rawText,
    config.expectedDueSen,
  );
  const { transactionStatus, statusKeywordsMatched } = detectTransactionStatus(rawText);
  const { payeeNameExtracted, payeeMatchStatus, payeeMatchScore, payeeMatchedVia } =
    extractAndMatchPayee(
      rawText,
      config.expectedPayeeName,
      config.payeeAliases,
      config.bankAccountLast4,
    );
  const { detectedBank, bankMatched } = detectBankInfo(rawText, config.expectedBankName);
  const { referenceId, normalizedReferenceId } = extractReferenceId(rawText);
  const { transactionDateIso, transactionDateRaw } = extractMalaysianDate(rawText);

  return {
    amountSen,
    amountConfidence,
    amountCandidates: candidates,
    transactionStatus,
    statusKeywordsMatched,
    payeeNameExtracted,
    payeeMatchStatus,
    payeeMatchScore,
    payeeMatchedVia,
    detectedBank,
    bankMatched,
    referenceId,
    normalizedReferenceId,
    transactionDateIso,
    transactionDateRaw,
    rawTextSnippet: rawText.trim().slice(0, 1500),
  };
}

function checkIsOldReceipt(
  transactionDateIso: string | null,
  billingCycleId?: CycleId,
  referenceDate?: Date,
): boolean {
  if (!transactionDateIso) return false;
  const parsedMs = Date.parse(`${transactionDateIso}T00:00:00Z`);
  if (!Number.isFinite(parsedMs)) return false;

  let anchorMs: number;
  if (billingCycleId && /^\d{4}-\d{2}$/.test(billingCycleId)) {
    anchorMs = Date.parse(`${billingCycleId}-01T00:00:00Z`);
  } else {
    anchorMs = (referenceDate ?? new Date()).getTime();
  }

  const ageDays = (anchorMs - parsedMs) / (1000 * 60 * 60 * 24);
  return ageDays > 35;
}

const AMOUNT_CONFIDENCE_RANK: Record<OcrAmountConfidence, number> = {
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
};

const PAYEE_STATUS_RANK: Record<OcrPayeeMatchStatus, number> = {
  MATCH: 3,
  PARTIAL_TRUNCATED: 2,
  MISMATCH: 1,
  NOT_FOUND: 0,
};

/**
 * Merges two parsed OCR results from complementary passes (e.g., PSM AUTO + SPARSE_TEXT,
 * or PDF text layer + rendered canvas OCR), selecting the most reliable value per field
 * while preserving safety-first failure/pending status detection.
 */
export function mergeParsedReceipts(
  primary: OcrParsedReceipt,
  secondary: OcrParsedReceipt,
): OcrParsedReceipt {
  const primaryAmtRank =
    primary.amountSen !== null ? AMOUNT_CONFIDENCE_RANK[primary.amountConfidence] : -1;
  const secondaryAmtRank =
    secondary.amountSen !== null ? AMOUNT_CONFIDENCE_RANK[secondary.amountConfidence] : -1;
  const useSecondaryAmount = secondaryAmtRank > primaryAmtRank;

  const seenCandidates = new Set<string>();
  const amountCandidates: OcrAmountCandidate[] = [];
  for (const cand of [...primary.amountCandidates, ...secondary.amountCandidates]) {
    const key = `${cand.amountSen}|${cand.lineText.trim()}`;
    if (!seenCandidates.has(key)) {
      seenCandidates.add(key);
      amountCandidates.push(cand);
    }
  }
  amountCandidates.sort((a, b) => b.score - a.score);

  const primaryPayeeRank = PAYEE_STATUS_RANK[primary.payeeMatchStatus];
  const secondaryPayeeRank = PAYEE_STATUS_RANK[secondary.payeeMatchStatus];
  const useSecondaryPayee =
    secondaryPayeeRank > primaryPayeeRank ||
    (secondaryPayeeRank === primaryPayeeRank && secondary.payeeMatchScore > primary.payeeMatchScore);

  // Safety-first transaction status: FAILED_OR_PENDING > SUCCESS > UNKNOWN
  let transactionStatus: OcrTransactionStatus;
  let statusKeywordsMatched: string[];
  if (
    primary.transactionStatus === 'FAILED_OR_PENDING' ||
    secondary.transactionStatus === 'FAILED_OR_PENDING'
  ) {
    transactionStatus = 'FAILED_OR_PENDING';
    statusKeywordsMatched = Array.from(
      new Set([
        ...(primary.transactionStatus === 'FAILED_OR_PENDING' ? primary.statusKeywordsMatched : []),
        ...(secondary.transactionStatus === 'FAILED_OR_PENDING'
          ? secondary.statusKeywordsMatched
          : []),
      ]),
    );
  } else if (primary.transactionStatus === 'SUCCESS' || secondary.transactionStatus === 'SUCCESS') {
    transactionStatus = 'SUCCESS';
    statusKeywordsMatched = Array.from(
      new Set([
        ...(primary.transactionStatus === 'SUCCESS' ? primary.statusKeywordsMatched : []),
        ...(secondary.transactionStatus === 'SUCCESS' ? secondary.statusKeywordsMatched : []),
      ]),
    );
  } else {
    transactionStatus = 'UNKNOWN';
    statusKeywordsMatched = [];
  }

  let detectedBank = primary.detectedBank;
  let bankMatched = primary.bankMatched;
  if (primary.bankMatched !== true && secondary.bankMatched === true) {
    detectedBank = secondary.detectedBank;
    bankMatched = secondary.bankMatched;
  } else if (!detectedBank && secondary.detectedBank) {
    detectedBank = secondary.detectedBank;
    bankMatched = secondary.bankMatched;
  }

  const useSecondaryRef = !primary.referenceId && Boolean(secondary.referenceId);
  const useSecondaryDate = !primary.transactionDateIso && Boolean(secondary.transactionDateIso);

  const primarySnippet = primary.rawTextSnippet.trim();
  const secondarySnippet = secondary.rawTextSnippet.trim();
  const rawTextSnippet = (
    secondarySnippet && !primarySnippet.includes(secondarySnippet.slice(0, 80))
      ? `${primarySnippet}\n---\n${secondarySnippet}`
      : primarySnippet || secondarySnippet
  ).slice(0, 1500);

  return {
    amountSen: useSecondaryAmount ? secondary.amountSen : primary.amountSen,
    amountConfidence: useSecondaryAmount ? secondary.amountConfidence : primary.amountConfidence,
    amountCandidates,
    transactionStatus,
    statusKeywordsMatched,
    payeeNameExtracted: useSecondaryPayee
      ? secondary.payeeNameExtracted
      : primary.payeeNameExtracted,
    payeeMatchStatus: useSecondaryPayee ? secondary.payeeMatchStatus : primary.payeeMatchStatus,
    payeeMatchScore: useSecondaryPayee ? secondary.payeeMatchScore : primary.payeeMatchScore,
    payeeMatchedVia: useSecondaryPayee ? secondary.payeeMatchedVia : primary.payeeMatchedVia,
    detectedBank,
    bankMatched,
    referenceId: useSecondaryRef ? secondary.referenceId : primary.referenceId,
    normalizedReferenceId: useSecondaryRef
      ? secondary.normalizedReferenceId
      : primary.normalizedReferenceId,
    transactionDateIso: useSecondaryDate
      ? secondary.transactionDateIso
      : primary.transactionDateIso,
    transactionDateRaw: useSecondaryDate
      ? secondary.transactionDateRaw
      : primary.transactionDateRaw,
    rawTextSnippet,
  };
}

/**
 * Constructs an actionable, human-in-the-loop `OcrVerificationSummary` from an already-parsed
 * receipt. Always sets `needsManualReview: true` — OCR NEVER confirms payments automatically.
 */
export function buildOcrSummaryFromParsed(
  params: Omit<BuildOcrSummaryParams, 'rawText'> & { parsed: OcrParsedReceipt },
): OcrVerificationSummary {
  const {
    parsed,
    sourceKind,
    config,
    expectedDueSen,
    fileSha256,
    existingSubmissions = [],
    excludeSubmissionId,
    scannedAt = new Date().toISOString(),
  } = params;

  const duplicateCheck = detectDuplicateSubmission(
    {
      fileSha256,
      referenceId: parsed.referenceId,
    },
    existingSubmissions,
    excludeSubmissionId,
  );

  const isOldReceipt = checkIsOldReceipt(
    parsed.transactionDateIso,
    config.billingCycleId,
    config.referenceDate,
  );

  let amountMatchStatus: OcrAmountMatchStatus;
  let differenceSen: Sen | null = null;
  let remainingAfterPaymentSen: Sen | null = null;

  if (parsed.amountSen === null) {
    amountMatchStatus = 'UNREADABLE';
  } else {
    differenceSen = parsed.amountSen - expectedDueSen;
    remainingAfterPaymentSen = expectedDueSen - parsed.amountSen;
    if (differenceSen === 0) {
      amountMatchStatus = 'EXACT_MATCH';
    } else if (differenceSen < 0) {
      amountMatchStatus = 'PARTIAL';
    } else {
      amountMatchStatus = 'OVERPAY';
    }
  }

  const warnings: string[] = [];

  if (parsed.transactionStatus === 'FAILED_OR_PENDING') {
    warnings.push(
      `Receipt indicates a failed, pending, or scheduled transfer (${parsed.statusKeywordsMatched.join(', ')}). Confirm funds arrived before approving.`,
    );
  }

  if (amountMatchStatus === 'UNREADABLE') {
    warnings.push(
      'Could not reliably read a transfer amount from this receipt. Inspect manually and enter the confirmed amount.',
    );
  } else {
    if (parsed.amountConfidence === 'low') {
      warnings.push(
        `Multiple competing amounts were detected — double-check that ${formatRm(parsed.amountSen!)} is the true transfer amount.`,
      );
    }
    if (amountMatchStatus === 'PARTIAL' && remainingAfterPaymentSen !== null) {
      warnings.push(
        `Partial payment detected: ${formatRm(parsed.amountSen!)} vs ${formatRm(expectedDueSen)} due (leftover balance ${formatRm(remainingAfterPaymentSen)}).`,
      );
    } else if (amountMatchStatus === 'OVERPAY' && differenceSen !== null) {
      warnings.push(
        `Overpayment detected: ${formatRm(parsed.amountSen!)} is ${formatRm(differenceSen)} above amount due (creates ${formatRm(differenceSen)} credit).`,
      );
    }
  }

  if (parsed.payeeMatchStatus === 'MISMATCH') {
    warnings.push(
      `Recipient name mismatch: detected "${parsed.payeeNameExtracted ?? 'Unknown'}" instead of "${config.expectedPayeeName}".`,
    );
  } else if (parsed.payeeMatchStatus === 'NOT_FOUND') {
    warnings.push(
      `Could not find recipient name on receipt. Verify the transfer was sent to "${config.expectedPayeeName}".`,
    );
  } else if (parsed.payeeMatchStatus === 'PARTIAL_TRUNCATED') {
    warnings.push(
      `Recipient name appears truncated or partially matched ("${parsed.payeeNameExtracted ?? 'account last 4'}") — verify it belongs to "${config.expectedPayeeName}".`,
    );
  }

  if (parsed.bankMatched === false && config.expectedBankName && parsed.detectedBank) {
    warnings.push(
      `Detected bank "${parsed.detectedBank}" differs from expected recipient bank "${config.expectedBankName}" (verify if this is only the sender's app header).`,
    );
  }

  if (duplicateCheck.isDuplicate) {
    const matchReason =
      duplicateCheck.matchType === 'BOTH'
        ? 'exact file & Reference ID'
        : duplicateCheck.matchType === 'FILE_HASH'
          ? 'exact same receipt file'
          : 'same Reference ID';
    const who = duplicateCheck.matchedTenantName ? ` (${duplicateCheck.matchedTenantName}` : '';
    const when = duplicateCheck.matchedCycleId
      ? `${who ? ', ' : ' ('}${duplicateCheck.matchedCycleId})`
      : who
        ? ')'
        : '';
    warnings.push(
      `Possible duplicate receipt: matches a previous submission via ${matchReason}${when}.`,
    );
  }

  if (isOldReceipt && parsed.transactionDateRaw) {
    warnings.push(
      `Receipt date (${parsed.transactionDateRaw}) is more than 35 days before this billing cycle.`,
    );
  }

  return {
    ...parsed,
    sourceKind,
    expectedDueSen,
    amountMatchStatus,
    differenceSen,
    remainingAfterPaymentSen,
    duplicateCheck,
    isOldReceipt,
    warnings,
    needsManualReview: true,
    scannedAt,
  };
}

/**
 * Parses receipt text and constructs an actionable, human-in-the-loop `OcrVerificationSummary`.
 * Always sets `needsManualReview: true` — OCR NEVER confirms payments automatically.
 */
export function buildOcrSummary(params: BuildOcrSummaryParams): OcrVerificationSummary {
  const { rawText, config, expectedDueSen, ...rest } = params;
  const parsed = parseReceiptText(rawText, {
    ...config,
    expectedDueSen: config.expectedDueSen ?? expectedDueSen,
  });
  return buildOcrSummaryFromParsed({
    ...rest,
    parsed,
    config,
    expectedDueSen,
  });
}
