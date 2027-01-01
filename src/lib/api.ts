import type {
  AdminPushConfig,
  AdminPushTestResult,
  AdminTenantWithToken,
  ApplyMoveInPackageRequest,
  ApplyRolloverRequest,
  BillItem,
  BillItemType,
  BillingCycle,
  ConfirmPaymentRequest,
  CreateSubmissionRequest,
  CycleId,
  CycleStatus,
  DepositTransaction,
  DepositTransactionType,
  FixedBillTemplate,
  HouseSettings,
  LedgerTransaction,
  MiscSplitMode,
  MoveInFeeTemplateItem,
  MoveOutDeductionItem,
  MoveOutSettlementResult,
  PaymentSubmission,
  QuickUploadConfig,
  RecordDepositBuyInRequest,
  RecordManualPaymentRequest,
  RejectPaymentRequest,
  RotateQuickUploadKeyResponse,
  RoundingMode,
  Sen,
  Tenant,
  TenantStatus,
} from '../../shared/types';
import { getAdminIdToken } from './firebase';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;

  constructor(status: number, message: string, code?: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface HouseOverviewResponse {
  house: HouseSettings;
  cycles: BillingCycle[];
  activeCycleId: CycleId;
  tenants: Tenant[];
  fixedBills: FixedBillTemplate[];
  billItems: BillItem[];
  submissions: PaymentSubmission[];
  ledgerTransactions: LedgerTransaction[];
  depositTransactions: DepositTransaction[];
}

export interface TenantPortalResolveResponse {
  tenant: Tenant;
  house: HouseSettings;
  activeCycleId: CycleId;
  submissions: PaymentSubmission[];
}

export interface AdminMeResponse {
  isAdmin: boolean;
  email?: string;
  uid?: string;
  error?: string;
}

export interface UpdateHouseSettingsRequest {
  houseName?: string;
  payeeName?: string;
  payeeAliases?: string[];
  bankName?: string;
  bankAccountNumber?: string;
  bankAccountLast4?: string;
  duitNowId?: string;
  defaultRoundingMode?: RoundingMode;
  dueDayOfMonth?: number;
  whatsappHeader?: string;
  moveInFeeTemplate?: MoveInFeeTemplateItem[];
}

export interface BinaryFileUploadPayload {
  fileName: string;
  mimeType: string;
  fileBase64: string;
}

export interface CreateTenantRequest {
  name: string;
  roomLabel?: string;
  baseRentSen: Sen;
  isHouseLead?: boolean;
  includeInDefaultSplits?: boolean;
  initialDepositSen?: Sen;
  moveInDate?: string | null;
  sortOrder?: number;
  notes?: string;
  cycleId?: CycleId;
  addRentToOpenCycle?: boolean;
  applyMoveInPackage?: boolean;
  moveInItems?: Array<{
    label: string;
    amountSen: Sen;
    creditsDeposit: boolean;
  }>;
}

export interface UpdateTenantRequest {
  name?: string;
  roomLabel?: string;
  baseRentSen?: Sen;
  isHouseLead?: boolean;
  includeInDefaultSplits?: boolean;
  status?: TenantStatus;
  moveInDate?: string | null;
  moveOutDate?: string | null;
  sortOrder?: number;
  notes?: string;
  syncOpenCycleRent?: boolean;
}

export interface MoveOutTenantRequest {
  cycleId: CycleId;
  deductions: MoveOutDeductionItem[];
  note?: string;
  moveOutDate?: string | null;
}

export interface CreateFixedBillRequest {
  label: string;
  amountSen: Sen;
  participantIds: string[];
  roundingMode?: RoundingMode;
  manualOverrides?: Record<string, Sen>;
  active?: boolean;
  sortOrder?: number;
}

export interface UpdateFixedBillRequest {
  label?: string;
  amountSen?: Sen;
  participantIds?: string[];
  roundingMode?: RoundingMode;
  manualOverrides?: Record<string, Sen>;
  active?: boolean;
  sortOrder?: number;
}

export interface CreateCycleRequest {
  id: CycleId;
  label: string;
  dueDate: string;
  roundingMode?: RoundingMode;
  notes?: string;
  populateRent?: boolean;
  populateFixedBills?: boolean;
  rolloverFromCycleId?: CycleId | null;
  rolloverTenantIds?: string[];
  lockSourceStatements?: boolean;
}

export interface UpdateCycleRequest {
  label?: string;
  dueDate?: string;
  status?: CycleStatus;
  roundingMode?: RoundingMode;
  notes?: string;
}

export interface CreateBillItemRequest {
  type: BillItemType;
  label: string;
  totalAmountSen: Sen;
  splitMode?: MiscSplitMode;
  participantIds?: string[];
  tenantId?: string | null;
  paidByTenantId?: string | null;
  roundingMode?: RoundingMode;
  manualOverrides?: Record<string, Sen>;
  templateId?: string | null;
  sourceCycleId?: CycleId | null;
  isCarryOver?: boolean;
  creditsDeposit?: boolean;
  notes?: string;
  sortOrder?: number;
  billProof?: BinaryFileUploadPayload | null;
}

export interface UpdateBillItemRequest {
  type?: BillItemType;
  label?: string;
  totalAmountSen?: Sen;
  splitMode?: MiscSplitMode;
  participantIds?: string[];
  tenantId?: string | null;
  paidByTenantId?: string | null;
  roundingMode?: RoundingMode;
  manualOverrides?: Record<string, Sen>;
  isCarryOver?: boolean;
  creditsDeposit?: boolean;
  notes?: string;
  sortOrder?: number;
  billProof?: BinaryFileUploadPayload | null;
  removeBillProof?: boolean;
}

export interface RecordDepositTransactionRequest {
  tenantId: string;
  type: DepositTransactionType;
  amountSen: Sen;
  label: string;
  note?: string;
  cycleId?: CycleId | null;
}

// ============================================================================
// Internal Request Helpers
// ============================================================================

async function parseErrorResponse(res: Response): Promise<ApiClientError> {
  let message = `Request failed (${res.status})`;
  let code: string | undefined;
  let details: unknown;

  try {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const body = (await res.json()) as { error?: string; code?: string; details?: unknown };
      if (typeof body.error === 'string' && body.error.trim()) {
        message = body.error;
      }
      code = body.code;
      details = body.details;
    } else {
      const text = await res.text();
      if (text.trim()) message = text.trim();
    }
  } catch {
    // Keep fallback status message
  }

  return new ApiClientError(res.status, message, code, details);
}

async function apiJson<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    body?: unknown;
    asAdmin?: boolean;
    tenantToken?: string | null;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (options.asAdmin) {
    const idToken = await getAdminIdToken();
    headers.Authorization = `Bearer ${idToken}`;
  }

  if (options.tenantToken) {
    headers['X-Tenant-Token'] = options.tenantToken;
  }

  const res = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  return (await res.json()) as T;
}

// ============================================================================
// Files & Protected Binary Fetching (Header-only Auth — Never `?token=` URLs)
// ============================================================================

export function getFileUrl(fileId: string): string {
  return `/api/files/${encodeURIComponent(fileId)}`;
}

export async function fetchProtectedFileBlobUrl(
  fileId: string,
  opts?: { asAdmin?: boolean; tenantToken?: string | null },
): Promise<{ url: string; mimeType: string }> {
  const headers: Record<string, string> = {};
  const url = `/api/files/${encodeURIComponent(fileId)}`;

  if (opts?.asAdmin) {
    const idToken = await getAdminIdToken();
    headers.Authorization = `Bearer ${idToken}`;
  } else if (opts?.tenantToken) {
    headers['X-Tenant-Token'] = opts.tenantToken;
  }

  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  const mimeType =
    res.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream';
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  return { url: objectUrl, mimeType };
}

// ============================================================================
// Public & Tenant Portal APIs
// ============================================================================

export function bootstrapHouseOverview(): Promise<HouseOverviewResponse> {
  return apiJson<HouseOverviewResponse>('/api/house/overview');
}

export function fetchHousePaymentInfo(): Promise<HouseSettings> {
  return apiJson<HouseSettings>('/api/house/payment-info');
}

export function resolveTenantPortalById(
  tenantId: string,
  cycleId?: string,
): Promise<TenantPortalResolveResponse> {
  const query = cycleId ? `?cycleId=${encodeURIComponent(cycleId)}` : '';
  return apiJson<TenantPortalResolveResponse>(
    `/api/tenants/${encodeURIComponent(tenantId)}/portal${query}`,
  );
}

export function submitTenantReceiptById(
  tenantId: string,
  payload: CreateSubmissionRequest,
): Promise<{ submission: PaymentSubmission }> {
  return apiJson<{ submission: PaymentSubmission }>(
    `/api/tenants/${encodeURIComponent(tenantId)}/submissions`,
    {
      method: 'POST',
      body: payload,
    },
  );
}

export function resolveTenantPortal(
  token: string,
  cycleId?: string,
): Promise<TenantPortalResolveResponse> {
  const query = cycleId ? `?cycleId=${encodeURIComponent(cycleId)}` : '';
  return apiJson<TenantPortalResolveResponse>(
    `/api/tenant/${encodeURIComponent(token)}/portal${query}`,
  );
}

export function submitTenantReceipt(
  token: string,
  payload: CreateSubmissionRequest,
): Promise<{ submission: PaymentSubmission }> {
  return apiJson<{ submission: PaymentSubmission }>(
    `/api/tenant/${encodeURIComponent(token)}/submissions`,
    {
      method: 'POST',
      body: payload,
    },
  );
}

// ============================================================================
// Admin Identity, Settings & Submissions
// ============================================================================

export async function checkAdminMe(): Promise<AdminMeResponse> {
  const idToken = await getAdminIdToken();
  const res = await fetch('/api/admin/me', {
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
  });

  if (res.status === 403) {
    try {
      const body = (await res.json()) as AdminMeResponse;
      return {
        isAdmin: false,
        email: body.email,
        uid: body.uid,
        error: body.error || 'This Google account is not authorized as house admin.',
      };
    } catch {
      return {
        isAdmin: false,
        error: 'This Google account is not authorized as house admin.',
      };
    }
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  return (await res.json()) as AdminMeResponse;
}

export function fetchAdminSettings(): Promise<HouseSettings> {
  return apiJson<HouseSettings>('/api/admin/settings', { asAdmin: true });
}

export function fetchAdminSubmissions(): Promise<PaymentSubmission[]> {
  return apiJson<PaymentSubmission[]>('/api/admin/submissions', { asAdmin: true });
}

export function fetchAdminTenantsWithTokens(): Promise<AdminTenantWithToken[]> {
  return apiJson<AdminTenantWithToken[]>('/api/admin/tenants', { asAdmin: true });
}

export function updateHouseSettings(patch: UpdateHouseSettingsRequest): Promise<HouseSettings> {
  return apiJson<HouseSettings>('/api/admin/settings', {
    method: 'PATCH',
    body: patch,
    asAdmin: true,
  });
}

export function uploadDuitNowQr(payload: BinaryFileUploadPayload): Promise<HouseSettings> {
  return apiJson<HouseSettings>('/api/admin/settings/duitnow-qr', {
    method: 'POST',
    body: payload,
    asAdmin: true,
  });
}

export function deleteDuitNowQr(): Promise<HouseSettings> {
  return apiJson<HouseSettings>('/api/admin/settings/duitnow-qr', {
    method: 'DELETE',
    asAdmin: true,
  });
}

// ============================================================================
// Admin Tenants & Move-Out Settlement
// ============================================================================

export function createTenant(payload: CreateTenantRequest): Promise<AdminTenantWithToken> {
  return apiJson<AdminTenantWithToken>('/api/admin/tenants', {
    method: 'POST',
    body: payload,
    asAdmin: true,
  });
}

export function updateTenant(
  tenantId: string,
  patch: UpdateTenantRequest,
): Promise<AdminTenantWithToken> {
  return apiJson<AdminTenantWithToken>(`/api/admin/tenants/${encodeURIComponent(tenantId)}`, {
    method: 'PATCH',
    body: patch,
    asAdmin: true,
  });
}

export function rotateTenantToken(
  tenantId: string,
): Promise<{ tenantId: string; accessToken: string }> {
  return apiJson<{ tenantId: string; accessToken: string }>(
    `/api/admin/tenants/${encodeURIComponent(tenantId)}/rotate-token`,
    {
      method: 'POST',
      asAdmin: true,
    },
  );
}

export function settleTenantMoveOut(
  tenantId: string,
  payload: MoveOutTenantRequest,
): Promise<MoveOutSettlementResult> {
  return apiJson<MoveOutSettlementResult>(
    `/api/admin/tenants/${encodeURIComponent(tenantId)}/move-out`,
    {
      method: 'POST',
      body: payload,
      asAdmin: true,
    },
  );
}

// ============================================================================
// Admin Fixed Recurring Bills
// ============================================================================

export function createFixedBill(payload: CreateFixedBillRequest): Promise<FixedBillTemplate> {
  return apiJson<FixedBillTemplate>('/api/admin/fixed-bills', {
    method: 'POST',
    body: payload,
    asAdmin: true,
  });
}

export function updateFixedBill(
  id: string,
  patch: UpdateFixedBillRequest,
): Promise<FixedBillTemplate> {
  return apiJson<FixedBillTemplate>(`/api/admin/fixed-bills/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
    asAdmin: true,
  });
}

export function deleteFixedBill(id: string): Promise<{ ok: true }> {
  return apiJson<{ ok: true }>(`/api/admin/fixed-bills/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    asAdmin: true,
  });
}

// ============================================================================
// Admin Billing Cycles, Rollover, Bill Items & Move-In Package
// ============================================================================

export function createCycle(payload: CreateCycleRequest): Promise<BillingCycle> {
  return apiJson<BillingCycle>('/api/admin/cycles', {
    method: 'POST',
    body: payload,
    asAdmin: true,
  });
}

export function updateCycle(cycleId: CycleId, patch: UpdateCycleRequest): Promise<BillingCycle> {
  return apiJson<BillingCycle>(`/api/admin/cycles/${encodeURIComponent(cycleId)}`, {
    method: 'PATCH',
    body: patch,
    asAdmin: true,
  });
}

export function deleteCycle(
  cycleId: CycleId,
  opts?: { removeCarryOvers?: boolean },
): Promise<{ ok: true; deletedCycleId: CycleId; deletedCount: number }> {
  const query = opts?.removeCarryOvers ? '?removeCarryOvers=true' : '';
  return apiJson<{ ok: true; deletedCycleId: CycleId; deletedCount: number }>(
    `/api/admin/cycles/${encodeURIComponent(cycleId)}${query}`,
    {
      method: 'DELETE',
      asAdmin: true,
    },
  );
}

export function applyRollover(
  payload: ApplyRolloverRequest,
): Promise<{ createdBillIds: string[] }> {
  return apiJson<{ createdBillIds: string[] }>('/api/admin/cycles/rollover', {
    method: 'POST',
    body: payload,
    asAdmin: true,
  });
}

export function createBillItem(
  cycleId: CycleId,
  payload: CreateBillItemRequest,
): Promise<BillItem> {
  return apiJson<BillItem>(`/api/admin/cycles/${encodeURIComponent(cycleId)}/bills`, {
    method: 'POST',
    body: payload,
    asAdmin: true,
  });
}

export function updateBillItem(
  cycleId: CycleId,
  billId: string,
  patch: UpdateBillItemRequest,
): Promise<BillItem> {
  return apiJson<BillItem>(
    `/api/admin/cycles/${encodeURIComponent(cycleId)}/bills/${encodeURIComponent(billId)}`,
    {
      method: 'PATCH',
      body: patch,
      asAdmin: true,
    },
  );
}

export function deleteBillItem(cycleId: CycleId, billId: string): Promise<{ ok: true }> {
  return apiJson<{ ok: true }>(
    `/api/admin/cycles/${encodeURIComponent(cycleId)}/bills/${encodeURIComponent(billId)}`,
    {
      method: 'DELETE',
      asAdmin: true,
    },
  );
}

export function applyMoveInPackage(
  payload: ApplyMoveInPackageRequest,
): Promise<{ createdBillIds: string[] }> {
  return apiJson<{ createdBillIds: string[] }>('/api/admin/cycles/move-in-package', {
    method: 'POST',
    body: payload,
    asAdmin: true,
  });
}

// ============================================================================
// Admin Receipt Submissions, Manual Payments & Deposits
// ============================================================================

export function confirmSubmission(
  submissionId: string,
  payload: ConfirmPaymentRequest,
): Promise<PaymentSubmission> {
  return apiJson<PaymentSubmission>(
    `/api/admin/submissions/${encodeURIComponent(submissionId)}/confirm`,
    {
      method: 'POST',
      body: payload,
      asAdmin: true,
    },
  );
}

export function rejectSubmission(
  submissionId: string,
  payload: RejectPaymentRequest,
): Promise<PaymentSubmission> {
  return apiJson<PaymentSubmission>(
    `/api/admin/submissions/${encodeURIComponent(submissionId)}/reject`,
    {
      method: 'POST',
      body: payload,
      asAdmin: true,
    },
  );
}

export function reverseSubmission(
  submissionId: string,
  payload: { note?: string } = {},
): Promise<PaymentSubmission> {
  return apiJson<PaymentSubmission>(
    `/api/admin/submissions/${encodeURIComponent(submissionId)}/reverse`,
    {
      method: 'POST',
      body: payload,
      asAdmin: true,
    },
  );
}

export function deleteSubmissionFile(submissionId: string): Promise<{ ok: true }> {
  return apiJson<{ ok: true }>(
    `/api/admin/submissions/${encodeURIComponent(submissionId)}/file`,
    {
      method: 'DELETE',
      asAdmin: true,
    },
  );
}

export function rescanSubmission(
  submissionId: string,
  ocrResult: CreateSubmissionRequest['ocrResult'],
): Promise<PaymentSubmission> {
  return apiJson<PaymentSubmission>(
    `/api/admin/submissions/${encodeURIComponent(submissionId)}/rescan`,
    {
      method: 'PATCH',
      body: { ocrResult },
      asAdmin: true,
    },
  );
}

export function recordManualPayment(
  payload: RecordManualPaymentRequest,
): Promise<LedgerTransaction> {
  return apiJson<LedgerTransaction>('/api/admin/payments/manual', {
    method: 'POST',
    body: payload,
    asAdmin: true,
  });
}

export function recordDepositTransaction(
  payload: RecordDepositTransactionRequest,
): Promise<DepositTransaction> {
  return apiJson<DepositTransaction>('/api/admin/deposits', {
    method: 'POST',
    body: payload,
    asAdmin: true,
  });
}

export function recordDepositBuyIn(
  payload: RecordDepositBuyInRequest,
): Promise<{ transactions: DepositTransaction[] }> {
  return apiJson<{ transactions: DepositTransaction[] }>('/api/admin/deposits/buy-in', {
    method: 'POST',
    body: payload,
    asAdmin: true,
  });
}

// ============================================================================
// Admin Push Notifications & WhatsApp Quick Upload
// ============================================================================

export function fetchAdminPushConfig(): Promise<AdminPushConfig> {
  return apiJson<AdminPushConfig>('/api/admin/notifications', { asAdmin: true });
}

export function updateAdminPushEnabled(enabled: boolean): Promise<AdminPushConfig> {
  return apiJson<AdminPushConfig>('/api/admin/notifications', {
    method: 'PATCH',
    body: { enabled },
    asAdmin: true,
  });
}

export function registerAdminPushSubscription(payload: {
  subscription: PushSubscriptionJSON;
  label: string;
}): Promise<AdminPushConfig & { deviceId: string }> {
  return apiJson<AdminPushConfig & { deviceId: string }>('/api/admin/notifications/subscribe', {
    method: 'POST',
    body: payload,
    asAdmin: true,
  });
}

export function deleteAdminPushSubscription(deviceId: string): Promise<AdminPushConfig> {
  return apiJson<AdminPushConfig>(
    `/api/admin/notifications/subscriptions/${encodeURIComponent(deviceId)}`,
    {
      method: 'DELETE',
      asAdmin: true,
    },
  );
}

export function sendAdminTestPush(): Promise<AdminPushTestResult> {
  return apiJson<AdminPushTestResult>('/api/admin/notifications/test', {
    method: 'POST',
    asAdmin: true,
  });
}

export function fetchQuickUploadConfig(): Promise<QuickUploadConfig> {
  return apiJson<QuickUploadConfig>('/api/admin/integrations/quick-upload', { asAdmin: true });
}

export function rotateQuickUploadKey(): Promise<RotateQuickUploadKeyResponse> {
  return apiJson<RotateQuickUploadKeyResponse>('/api/admin/integrations/quick-upload/rotate-key', {
    method: 'POST',
    asAdmin: true,
  });
}

export function updateQuickUploadEnabled(enabled: boolean): Promise<QuickUploadConfig> {
  return apiJson<QuickUploadConfig>('/api/admin/integrations/quick-upload', {
    method: 'PATCH',
    body: { enabled },
    asAdmin: true,
  });
}
