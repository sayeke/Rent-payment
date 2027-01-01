/**
 * Core domain, OCR, API, and Firestore types for House Ledger (MYR Rent & Bills Tracker).
 *
 * Conventions:
 * - All monetary amounts use integer sen (`RM 572.30` === `57230`) to prevent floating-point drift.
 * - Positive values represent charges/amounts owed; negative values represent credits/deductions.
 * - Public `Tenant` and `HouseSettings` types carry ZERO PII (no personal emails, IC numbers, or auth tokens).
 */

/** Integer Malaysian sen (`RM 1.00` = `100`). */
export type Sen = number;

/** Billing cycle identifier in `YYYY-MM` format (e.g., `'2026-12'`). */
export type CycleId = string;

/** ISO-8601 UTC timestamp string. */
export type IsoTimestamp = string;

/**
 * Split rounding strategies:
 * - `'smart'` (default): round to nearest sen; if last digit is 6..9 (e.g. `.38`), round away from zero to next 10 sen (`.40`); if 0..5 (e.g. `.33`), keep as-is.
 * - `'exact'`: round to nearest sen.
 * - `'round_up_10'`: ceil magnitude to the next 10 sen.
 */
export type RoundingMode = 'smart' | 'exact' | 'round_up_10';

// ============================================================================
// Firestore Collection Names
// ============================================================================

export const COLLECTIONS = {
  SETTINGS: 'settings',
  TENANTS: 'tenants',
  TENANT_TOKENS: 'tenant_tokens',
  FIXED_BILLS: 'fixed_bills',
  CYCLES: 'cycles',
  BILL_ITEMS: 'bill_items',
  PAYMENT_SUBMISSIONS: 'payment_submissions',
  PAYMENT_SUBMISSION_PRIVATE: 'payment_submission_private',
  LEDGER_TRANSACTIONS: 'ledger_transactions',
  DEPOSIT_TRANSACTIONS: 'deposit_transactions',
  RECEIPT_FILES: 'receipt_files',
} as const;

export type CollectionName = (typeof COLLECTIONS)[keyof typeof COLLECTIONS];

// ============================================================================
// House Settings & Move-In Template (Public-safe `settings/house` vs server-only `settings/payment_instructions`)
// ============================================================================

export interface MoveInFeeTemplateItem {
  id: string;
  label: string;
  amountSen: Sen;
  /** When true, confirming/applying this item credits the tenant's deposit counter. */
  creditsDeposit: boolean;
  enabled: boolean;
}

/** Server-only payout coordinates stored in `settings/payment_instructions` (never world-readable). */
export interface PaymentInstructionsSettings {
  payeeName: string;
  payeeAliases: string[];
  bankName: string;
  bankAccountNumber: string;
  bankAccountLast4?: string;
  duitNowId?: string;
  duitNowQrFileId?: string | null;
  duitNowQrMimeType?: string | null;
  updatedAt: IsoTimestamp;
}

/**
 * Public `settings/house` carries ONLY non-PII house configuration (`houseName`, `currency`,
 * `bankName`, `bankAccountLast4`, `hasDuitNowQr`, `defaultRoundingMode`, `dueDayOfMonth`,
 * `moveInFeeTemplate`, `updatedAt`).
 * Private payout fields (`payeeName`, `payeeAliases`, `bankAccountNumber`, `duitNowId`,
 * `duitNowQrFileId`, `duitNowQrMimeType`) live in server-only `settings/payment_instructions`
 * and are merged onto `HouseSettings` exclusively by authenticated Admin & Tenant portal endpoints.
 */
export interface HouseSettings {
  houseName: string;
  currency: 'MYR';
  /** Expected recipient display name (server-only in `settings/payment_instructions`; merged on authenticated endpoints). */
  payeeName?: string;
  /** Optional alternate payee names/abbreviations recognized by OCR (server-only). */
  payeeAliases?: string[];
  /** Expected recipient bank name (default: 'CIMB'). */
  bankName: string;
  /** Optional bank account number displayed to authenticated tenants on "How to Pay" (server-only). */
  bankAccountNumber?: string;
  /** Optional last 4 digits of recipient bank account for OCR verification. */
  bankAccountLast4?: string;
  /** Optional DuitNow ID/proxy shown to authenticated tenants on "How to Pay" (server-only). */
  duitNowId?: string;
  /** Safe boolean indicator telling public views whether a DuitNow QR has been configured. */
  hasDuitNowQr?: boolean;
  /** Optional file ID in `receipt_files` for the house DuitNow QR image (server-only). */
  duitNowQrFileId?: string | null;
  duitNowQrMimeType?: string | null;
  defaultRoundingMode: RoundingMode;
  dueDayOfMonth: number;
  whatsappHeader?: string;
  moveInFeeTemplate: MoveInFeeTemplateItem[];
  updatedAt: IsoTimestamp;
}

// ============================================================================
// Tenants (Public-safe Tenant vs Admin-only AdminTenantWithToken)
// ============================================================================

export type TenantStatus = 'active' | 'moved_out';

/** Public-safe tenant profile (ZERO PII, no accessToken). */
export interface Tenant {
  id: string;
  name: string;
  roomLabel?: string;
  baseRentSen: Sen;
  /**
   * True for the house lead / admin resident (e.g. Aryan).
   * Included in shared bill denominators when selected in `participantIds`,
   * but statement status is `SELF_SETTLED` and excluded from Outstanding KPIs.
   */
  isHouseLead: boolean;
  includeInDefaultSplits: boolean;
  status: TenantStatus;
  depositBalanceSen: Sen;
  moveInDate?: string | null;
  moveOutDate?: string | null;
  sortOrder: number;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

/** Admin-only projection extending `Tenant` with the personal portal access token. */
export interface AdminTenantWithToken extends Tenant {
  accessToken: string;
  notes?: string;
}

export interface TenantTokenRecord {
  tenantId: string;
  active: boolean;
  createdAt: IsoTimestamp;
  rotatedAt?: IsoTimestamp;
}

// ============================================================================
// Recurring Shared Bill Templates
// ============================================================================

export interface FixedBillTemplate {
  id: string;
  label: string;
  amountSen: Sen;
  participantIds: string[];
  roundingMode?: RoundingMode;
  manualOverrides?: Record<string, Sen>;
  active: boolean;
  sortOrder: number;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

// ============================================================================
// Billing Cycles & Bill Items
// ============================================================================

export type CycleStatus = 'open' | 'closed';

export interface BillingCycle {
  id: CycleId;
  label: string;
  dueDate: string;
  status: CycleStatus;
  roundingMode: RoundingMode;
  rolloverAppliedFromCycleId?: CycleId | null;
  notes?: string;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export type BillItemType = 'rent' | 'fixed_shared' | 'variable_shared' | 'misc';

export type MiscSplitMode = 'equal' | 'individual' | 'reimbursement';

export interface BillItem {
  id: string;
  cycleId: CycleId;
  type: BillItemType;
  label: string;
  totalAmountSen: Sen;
  /** Used when `type === 'misc'`: `'equal'`, `'individual'`, or `'reimbursement'`. */
  splitMode?: MiscSplitMode;
  /** Tenants sharing the cost (`fixed_shared`, `variable_shared`, `misc:equal`, `misc:reimbursement`). */
  participantIds: string[];
  /** Single target tenant for per-tenant `rent` or `misc:individual` charges/credits. */
  tenantId?: string | null;
  /** For `misc:reimbursement`: the housemate who paid `totalAmountSen` upfront. */
  paidByTenantId?: string | null;
  /** Optional item-level rounding override (defaults to cycle rounding mode). */
  roundingMode?: RoundingMode;
  /** Optional per-tenant manual share override in integer sen. */
  manualOverrides?: Record<string, Sen>;
  /** Links back to `FixedBillTemplate.id` when generated from a recurring template. */
  templateId?: string | null;
  /** Source cycle if created via month rollover. */
  sourceCycleId?: CycleId | null;
  isCarryOver?: boolean;
  /** True for move-in deposit line items (e.g. `1050 Deposit`). */
  creditsDeposit?: boolean;
  /** Optional link back to a payment submission that auto-created a deposit-share bill credit. */
  sourceSubmissionId?: string | null;
  /** Optional utility bill proof file stored in `receipt_files`. */
  billProofFileId?: string | null;
  billProofName?: string | null;
  billProofMimeType?: string | null;
  notes?: string;
  sortOrder: number;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

// ============================================================================
// Statements & Cycle Overview
// ============================================================================

export type StatementLineKind =
  | 'rent'
  | 'fixed_shared'
  | 'variable_shared'
  | 'misc_shared'
  | 'misc_individual'
  | 'reimbursement_share'
  | 'reimbursement_credit'
  | 'carry_over'
  | 'move_in_fee';

export interface StatementLineItem {
  billItemId: string;
  type: BillItemType;
  kind: StatementLineKind;
  label: string;
  /** Signed sen: positive = owed charge, negative = credit / upfront reimbursement offset. */
  amountSen: Sen;
  splitDetail?: string;
  isOverridden: boolean;
  totalBillSen?: Sen;
  participantCount?: number;
  paidByTenantId?: string | null;
  billProofFileId?: string | null;
  billProofName?: string | null;
  billProofMimeType?: string | null;
  creditsDeposit?: boolean;
}

export type StatementStatus =
  | 'SELF_SETTLED'
  | 'PAID'
  | 'OVERPAID'
  | 'PENDING_REVIEW'
  | 'PARTIAL'
  | 'UNPAID'
  | 'CARRIED_FORWARD';

export interface TenantStatement {
  cycleId: CycleId;
  tenantId: string;
  tenantName: string;
  isHouseLead: boolean;
  lines: StatementLineItem[];
  /** Sum of all positive line amounts (>= 0). */
  chargesTotalSen: Sen;
  /** Sum of all negative line amounts (<= 0). */
  creditsTotalSen: Sen;
  /** Net bill total (`chargesTotalSen + creditsTotalSen`). */
  totalDueSen: Sen;
  /** Sum of active confirmed `LedgerTransaction` entries for this tenant & cycle. */
  confirmedPaidSen: Sen;
  /** Informational sum of `PENDING_REVIEW` submissions (never subtracted from `balanceSen`). */
  pendingReviewSen: Sen;
  pendingSubmissionCount: number;
  /** `totalDueSen - confirmedPaidSen`: `> 0` owed, `0` paid, `< 0` overpayment credit. */
  balanceSen: Sen;
  status: StatementStatus;
  /** WhatsApp-style compact breakdown string (e.g. `100 + 16.5 (main door+locker) + 400 (rent)`). */
  formulaString: string;
  isCarriedForward: boolean;
}

export interface CycleOverview {
  cycleId: CycleId;
  statements: TenantStatement[];
  /** Sum of positive `totalDueSen` across non-house-lead tenants. */
  collectibleExpectedSen: Sen;
  /** Sum of `confirmedPaidSen` across non-house-lead tenants. */
  collectiblePaidSen: Sen;
  /** Sum of positive `balanceSen` across non-house-lead tenants (`SELF_SETTLED` excluded). */
  totalOutstandingSen: Sen;
  /** Sum of `Math.abs(balanceSen)` where `balanceSen < 0` for non-house-lead tenants. */
  totalOverpaymentCreditsSen: Sen;
  pendingReviewCount: number;
  pendingReviewAmountSen: Sen;
  paidTenantCount: number;
  totalBillableTenantCount: number;
  /** Total gross positive house bills across all items in the cycle. */
  houseTotalExpensesSen: Sen;
}

// ============================================================================
// Rollover & Move-Out Settlement
// ============================================================================

export interface RolloverCandidate {
  tenantId: string;
  tenantName: string;
  sourceCycleId: CycleId;
  /** Non-zero balance from prior cycle (`> 0` arrears, `< 0` credit). */
  balanceSen: Sen;
  kind: 'ARREARS' | 'CREDIT';
  suggestedLabel: string;
  selectedByDefault: boolean;
}

export interface MoveOutDeductionItem {
  id?: string;
  label: string;
  /** Non-negative deduction amount in sen. */
  amountSen: Sen;
}

export interface MoveOutSettlementInput {
  tenantId: string;
  tenantName: string;
  heldDepositSen: Sen;
  /** Positive if tenant still owes rent/bills; negative if tenant has overpayment credit. */
  unpaidBalanceSen: Sen;
  deductions: MoveOutDeductionItem[];
}

export type MoveOutSettlementDirection = 'REFUND_TO_TENANT' | 'TENANT_OWES' | 'SETTLED_ZERO';

export interface MoveOutSettlementResult {
  tenantId: string;
  tenantName: string;
  heldDepositSen: Sen;
  unpaidBalanceSen: Sen;
  deductionsTotalSen: Sen;
  deductions: MoveOutDeductionItem[];
  /** `heldDepositSen - unpaidBalanceSen - deductionsTotalSen`. Positive = refund; negative = tenant owes. */
  netRefundSen: Sen;
  direction: MoveOutSettlementDirection;
  summaryText: string;
}

// ============================================================================
// Deposit Ledger
// ============================================================================

export type DepositTransactionType = 'MOVE_IN' | 'TOP_UP' | 'DEDUCTION' | 'REFUND' | 'ADJUSTMENT';

export interface DepositTransaction {
  id: string;
  tenantId: string;
  type: DepositTransactionType;
  /** Signed delta applied to `depositBalanceSen` (+ for MOVE_IN/TOP_UP, - for DEDUCTION/REFUND). */
  amountSen: Sen;
  label: string;
  cycleId?: CycleId | null;
  submissionId?: string | null;
  note?: string;
  /** Optional non-PII buy-in payout metadata when a new tenant's deposit is split among existing holders. */
  payoutCreditSen?: Sen | null;
  sourceTenantId?: string | null;
  sourceTenantName?: string | null;
  sourceDepositTotalSen?: Sen | null;
  splitCount?: number | null;
  createdBy: string;
  createdAt: IsoTimestamp;
}

// ============================================================================
// Payment Submissions, Ledger Transactions & Binary Files
// ============================================================================

export type PaymentSubmissionStatus =
  | 'PENDING_REVIEW'
  | 'CONFIRMED_FULL'
  | 'CONFIRMED_PARTIAL'
  | 'REJECTED'
  | 'REVERSED';

export type RejectionReasonCode =
  | 'WRONG_PAYEE'
  | 'WRONG_AMOUNT'
  | 'UNREADABLE'
  | 'DUPLICATE'
  | 'NOT_RECEIVED'
  | 'FAILED_TXN'
  | 'OTHER';

export type LedgerTransactionType =
  | 'RECEIPT_CONFIRM'
  | 'MANUAL_PAYMENT'
  | 'REVERSAL'
  | 'CARRYOVER_SETTLED';

export interface LedgerTransaction {
  id: string;
  cycleId: CycleId;
  tenantId: string;
  type: LedgerTransactionType;
  /** Positive reduces balance owed; negative for `REVERSAL`. */
  amountSen: Sen;
  submissionId?: string | null;
  relatedTransactionId?: string | null;
  note?: string;
  /** Optional non-PII buy-in payout metadata when a new tenant's deposit is split among existing holders. */
  payoutCreditSen?: Sen | null;
  sourceTenantId?: string | null;
  sourceTenantName?: string | null;
  sourceDepositTotalSen?: Sen | null;
  splitCount?: number | null;
  createdBy: string;
  createdAt: IsoTimestamp;
}

/** Safe non-PII OCR verification badge stored on public `payment_submissions/{id}`. */
export interface OcrSummaryBadge {
  amountMatchStatus: OcrAmountMatchStatus;
  payeeMatchStatus: OcrPayeeMatchStatus;
  transactionStatus: OcrTransactionStatus;
  isDuplicate: boolean;
  warningCount: number;
}

/**
 * Server-only private receipt metadata and OCR verification details stored in
 * `payment_submission_private/{submissionId}` (never world-readable).
 */
export interface PaymentSubmissionPrivate {
  submissionId: string;
  cycleId: CycleId;
  tenantId: string;
  receiptFileId: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  fileSha256: string;
  tenantNote?: string;
  ocrResult: OcrVerificationSummary;
  ocrPending?: boolean;
  reviewedByEmail?: string | null;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface PaymentSubmission {
  id: string;
  cycleId: CycleId;
  tenantId: string;
  tenantName: string;
  status: PaymentSubmissionStatus;
  /** Safe boolean indicating whether a receipt binary is still attached. */
  hasReceiptFile?: boolean;
  /** Non-PII summary badge safe for public `payment_submissions`. */
  ocrSummaryBadge?: OcrSummaryBadge;
  /** Private receipt fields populated on authenticated Admin & Tenant portal endpoints. */
  receiptFileId?: string;
  fileName?: string;
  mimeType?: string;
  fileSizeBytes?: number;
  fileSha256?: string;
  declaredAmountSen?: Sen | null;
  tenantNote?: string;
  ocrResult?: OcrVerificationSummary;
  /** True when uploaded via WhatsApp shortcut before browser-side OCR has run. */
  ocrPending?: boolean;
  /** Always `0` while `PENDING_REVIEW` or `REJECTED`; set manually by Admin upon confirmation. */
  confirmedAmountSen: Sen;
  ledgerTransactionId?: string | null;
  rejectionReasonCode?: RejectionReasonCode | null;
  rejectionNote?: string | null;
  /** Non-PII public actor label (e.g. `'House Admin'`). */
  reviewedBy?: string | null;
  reviewedAt?: IsoTimestamp | null;
  submittedAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export type ReceiptFileKind = 'payment_receipt' | 'utility_bill' | 'duitnow_qr';

export interface ReceiptFileMetadata {
  id: string;
  kind: ReceiptFileKind;
  tenantId?: string | null;
  cycleId?: CycleId | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  createdAt: IsoTimestamp;
}

// ============================================================================
// Client-Side Malaysian Bank OCR Types
// ============================================================================

export type OcrSourceKind = 'pdf_text' | 'pdf_canvas_ocr' | 'image_ocr';

export type OcrAmountConfidence = 'high' | 'medium' | 'low' | 'none';

export type OcrAmountMatchStatus = 'EXACT_MATCH' | 'PARTIAL' | 'OVERPAY' | 'UNREADABLE';

export type OcrPayeeMatchStatus = 'MATCH' | 'PARTIAL_TRUNCATED' | 'MISMATCH' | 'NOT_FOUND';

export type OcrTransactionStatus = 'SUCCESS' | 'FAILED_OR_PENDING' | 'UNKNOWN';

export interface OcrAmountCandidate {
  amountSen: Sen;
  rawMatch: string;
  lineIndex: number;
  lineText: string;
  score: number;
  reasons: string[];
  excluded: boolean;
}

export interface OcrDuplicateMatch {
  isDuplicate: boolean;
  matchType: 'NONE' | 'FILE_HASH' | 'REFERENCE_ID' | 'BOTH';
  matchedSubmissionId?: string | null;
  matchedCycleId?: CycleId | null;
  matchedTenantName?: string | null;
  matchedSubmittedAt?: IsoTimestamp | null;
}

export interface OcrParsedReceipt {
  amountSen: Sen | null;
  amountConfidence: OcrAmountConfidence;
  amountCandidates: OcrAmountCandidate[];
  transactionStatus: OcrTransactionStatus;
  statusKeywordsMatched: string[];
  payeeNameExtracted: string | null;
  payeeMatchStatus: OcrPayeeMatchStatus;
  payeeMatchScore: number;
  payeeMatchedVia: 'name' | 'alias' | 'account_last4' | 'none';
  detectedBank: string | null;
  bankMatched: boolean | null;
  referenceId: string | null;
  normalizedReferenceId: string | null;
  transactionDateIso: string | null;
  transactionDateRaw: string | null;
  rawTextSnippet: string;
}

export interface OcrVerificationSummary extends OcrParsedReceipt {
  sourceKind: OcrSourceKind;
  expectedDueSen: Sen;
  amountMatchStatus: OcrAmountMatchStatus;
  /** `amountSen - expectedDueSen` (`0` exact, `< 0` short/partial, `> 0` overpay, `null` unreadable). */
  differenceSen: Sen | null;
  /** `expectedDueSen - amountSen` (`0` settled, `> 0` leftover owed, `< 0` credit, `null` unreadable). */
  remainingAfterPaymentSen: Sen | null;
  duplicateCheck: OcrDuplicateMatch;
  isOldReceipt: boolean;
  warnings: string[];
  /** OCR is strictly assist-only and NEVER auto-confirms payments. */
  needsManualReview: true;
  scannedAt: IsoTimestamp;
}

// ============================================================================
// API Request & Response Contracts
// ============================================================================

export interface ApiErrorResponse {
  error: string;
  code?: string;
  details?: unknown;
}

export interface TenantPortalResponse {
  house: HouseSettings;
  tenant: Tenant;
  cycles: BillingCycle[];
  activeCycleId: CycleId;
  statement: TenantStatement | null;
  submissions: PaymentSubmission[];
  ledgerTransactions: LedgerTransaction[];
  depositTransactions: DepositTransaction[];
  history: Array<{
    cycle: BillingCycle;
    statement: TenantStatement;
    submissions: PaymentSubmission[];
  }>;
}

export interface AdminBootstrapResponse {
  house: HouseSettings;
  tenants: AdminTenantWithToken[];
  fixedBills: FixedBillTemplate[];
  cycles: BillingCycle[];
  activeCycleId: CycleId;
  billItems: BillItem[];
  overview: CycleOverview;
  submissions: PaymentSubmission[];
  ledgerTransactions: LedgerTransaction[];
  depositTransactions: DepositTransaction[];
}

export interface CreateSubmissionRequest {
  cycleId: CycleId;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  fileSha256: string;
  fileBase64: string;
  declaredAmountSen?: Sen | null;
  tenantNote?: string;
  ocrResult: OcrVerificationSummary;
}

export interface ConfirmPaymentRequest {
  mode: 'CONFIRMED_FULL' | 'CONFIRMED_PARTIAL';
  confirmedAmountSen: Sen;
  note?: string;
  creditDepositSen?: Sen;
  redistributeDepositToTenantIds?: string[];
  applyBillCreditToRecipients?: boolean;
}

export interface RejectPaymentRequest {
  reasonCode: RejectionReasonCode;
  note?: string;
}

export interface RecordManualPaymentRequest {
  cycleId: CycleId;
  tenantId: string;
  amountSen: Sen;
  note?: string;
  creditDepositSen?: Sen;
  redistributeDepositToTenantIds?: string[];
  applyBillCreditToRecipients?: boolean;
}

export interface RecordDepositBuyInRequest {
  payerTenantId: string;
  amountSen: Sen;
  recipientTenantIds: string[];
  cycleId?: CycleId | null;
  applyBillCreditToRecipients?: boolean;
  note?: string;
}

export interface ApplyRolloverRequest {
  sourceCycleId: CycleId;
  targetCycleId: CycleId;
  tenantIds: string[];
  lockSourceStatements?: boolean;
}

export interface ApplyMoveInPackageRequest {
  cycleId: CycleId;
  tenantId: string;
  items: Array<{
    label: string;
    amountSen: Sen;
    creditsDeposit: boolean;
  }>;
}

// ============================================================================
// Admin Web Push Notifications & WhatsApp Quick Upload Integrations
// ============================================================================

export interface AdminPushDevice {
  id: string;
  label: string;
  endpointHost: string;
  createdAt: IsoTimestamp;
  lastNotifiedAt: IsoTimestamp | null;
}

export interface AdminPushConfig {
  enabled: boolean;
  vapidPublicKey: string;
  devices: AdminPushDevice[];
}

export interface AdminPushTestResult {
  sent: number;
  failed: number;
  removed: number;
  errors: string[];
}

export interface QuickUploadConfig {
  enabled: boolean;
  hasKey: boolean;
  keyPrefix: string | null;
  updatedAt: IsoTimestamp | null;
  lastUsedAt: IsoTimestamp | null;
}

export interface RotateQuickUploadKeyResponse {
  key: string;
  config: QuickUploadConfig;
}

