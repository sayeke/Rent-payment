import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  Edit3,
  FileText,
  Home,
  Loader2,
  Paperclip,
  Plus,
  Receipt,
  Repeat,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { calculateEqualSplit, calculateReimbursementSplit } from '../../../shared/calculator';
import { formatCompactRm, formatRm } from '../../../shared/money';
import type {
  BillItem,
  BillingCycle,
  FixedBillTemplate,
  HouseSettings,
  MiscSplitMode,
  RoundingMode,
  Sen,
  Tenant,
} from '../../../shared/types';
import { formatBytesHuman, prepareReceiptForUpload } from '../../ocr/compress';
import {
  createBillItem,
  createFixedBill,
  deleteBillItem,
  deleteFixedBill,
  updateBillItem,
  updateFixedBill,
  type BinaryFileUploadPayload,
} from '../../lib/api';
import { FileViewerModal } from '../shared/FileViewerModal';
import { ModalSheet } from '../shared/ModalSheet';
import { MoneyText } from '../shared/MoneyText';
import {
  describeRoundingEffect,
  extractErrorMessage,
  parseRmInputToSen,
  senToEditableRm,
  sortTenants,
} from './adminUtils';

export interface AdminBillsTabProps {
  activeCycle: BillingCycle | null;
  settings: HouseSettings | null;
  tenants: Tenant[];
  fixedBills: FixedBillTemplate[];
  billItems: BillItem[];
  prefillMiscTenantId?: string | null;
  onClearPrefillMisc?: () => void;
}

interface PendingUploadFile {
  payload: BinaryFileUploadPayload;
  sizeBytes: number;
}

interface ActiveProof {
  fileId: string;
  fileName?: string | null;
  mimeType?: string | null;
}

export function AdminBillsTab({
  activeCycle,
  settings,
  tenants,
  fixedBills,
  billItems,
  prefillMiscTenantId,
  onClearPrefillMisc,
}: AdminBillsTabProps) {
  const activeTenants = useMemo(
    () => sortTenants(tenants.filter((t) => t.status === 'active')),
    [tenants],
  );
  const allTenantsSorted = useMemo(() => sortTenants(tenants), [tenants]);
  const tenantsById = useMemo(() => {
    const map: Record<string, Tenant> = {};
    for (const t of tenants) map[t.id] = t;
    return map;
  }, [tenants]);

  const defaultParticipantIds = useMemo(() => {
    const defaults = activeTenants.filter((t) => t.includeInDefaultSplits).map((t) => t.id);
    return defaults.length > 0 ? defaults : activeTenants.map((t) => t.id);
  }, [activeTenants]);

  const cycleRounding: RoundingMode =
    activeCycle?.roundingMode ?? settings?.defaultRoundingMode ?? 'smart';

  const cycleBills = useMemo(() => {
    if (!activeCycle) return [];
    return billItems
      .filter((b) => b.cycleId === activeCycle.id)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }, [activeCycle, billItems]);

  const rentBills = useMemo(() => cycleBills.filter((b) => b.type === 'rent'), [cycleBills]);
  const fixedMonthBills = useMemo(
    () => cycleBills.filter((b) => b.type === 'fixed_shared'),
    [cycleBills],
  );
  const variableBills = useMemo(
    () => cycleBills.filter((b) => b.type === 'variable_shared'),
    [cycleBills],
  );
  const miscBills = useMemo(() => cycleBills.filter((b) => b.type === 'misc'), [cycleBills]);

  const [toast, setToast] = useState<string | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [viewingProof, setViewingProof] = useState<ActiveProof | null>(null);

  // Busy states for quick actions
  const [busyId, setBusyId] = useState<string | null>(null);
  const [syncingRent, setSyncingRent] = useState(false);

  // Inline rent editing
  const [editingRentId, setEditingRentId] = useState<string | null>(null);
  const [editingRentRm, setEditingRentRm] = useState('');

  // ---- Fixed Template Modal State ----
  const [fixedModalOpen, setFixedModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<FixedBillTemplate | null>(null);
  const [tplLabel, setTplLabel] = useState('');
  const [tplAmountRm, setTplAmountRm] = useState('');
  const [tplParticipants, setTplParticipants] = useState<string[]>([]);
  const [tplAlsoApply, setTplAlsoApply] = useState(true);
  const [savingTpl, setSavingTpl] = useState(false);
  const [tplError, setTplError] = useState<string | null>(null);

  // ---- Variable / Fixed Instance Bill Modal State ----
  const [sharedModalOpen, setSharedModalOpen] = useState(false);
  const [sharedModalKind, setSharedModalKind] = useState<'variable_shared' | 'fixed_shared'>(
    'variable_shared',
  );
  const [editingSharedBill, setEditingSharedBill] = useState<BillItem | null>(null);
  const [sharedLabel, setSharedLabel] = useState('');
  const [sharedAmountRm, setSharedAmountRm] = useState('');
  const [sharedParticipants, setSharedParticipants] = useState<string[]>([]);
  const [sharedOverridesOpen, setSharedOverridesOpen] = useState(false);
  const [sharedOverridesRm, setSharedOverridesRm] = useState<Record<string, string>>({});
  const [sharedProofFile, setSharedProofFile] = useState<PendingUploadFile | null>(null);
  const [sharedRemoveProof, setSharedRemoveProof] = useState(false);
  const [preparingSharedProof, setPreparingSharedProof] = useState(false);
  const [savingShared, setSavingShared] = useState(false);
  const [sharedError, setSharedError] = useState<string | null>(null);
  const sharedFileRef = useRef<HTMLInputElement>(null);

  // ---- Misc Charge / Credit / Reimbursement Modal State ----
  const [miscModalOpen, setMiscModalOpen] = useState(false);
  const [editingMiscBill, setEditingMiscBill] = useState<BillItem | null>(null);
  const [miscMode, setMiscMode] = useState<MiscSplitMode>('equal');
  const [miscLabel, setMiscLabel] = useState('');
  const [miscAmountRm, setMiscAmountRm] = useState('');
  const [miscSign, setMiscSign] = useState<'charge' | 'credit'>('charge');
  const [miscParticipants, setMiscParticipants] = useState<string[]>([]);
  const [miscTargetTenantId, setMiscTargetTenantId] = useState('');
  const [miscPaidByTenantId, setMiscPaidByTenantId] = useState('');
  const [miscCreditsDeposit, setMiscCreditsDeposit] = useState(false);
  const [miscProofFile, setMiscProofFile] = useState<PendingUploadFile | null>(null);
  const [miscRemoveProof, setMiscRemoveProof] = useState(false);
  const [preparingMiscProof, setPreparingMiscProof] = useState(false);
  const [savingMisc, setSavingMisc] = useState(false);
  const [miscError, setMiscError] = useState<string | null>(null);
  const miscFileRef = useRef<HTMLInputElement>(null);

  // Handle jump from Overview "+ Misc" shortcut
  useEffect(() => {
    if (!prefillMiscTenantId || !activeCycle) return;
    openAddMiscModal('individual', prefillMiscTenantId);
    onClearPrefillMisc?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillMiscTenantId, activeCycle?.id]);

  // ============================================================================
  // Helpers for participant chip toggles
  // ============================================================================
  const toggleChip = (list: string[], id: string): string[] =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

  // ============================================================================
  // 1. Fixed Recurring Templates Handlers
  // ============================================================================
  const openAddTemplate = () => {
    setEditingTemplate(null);
    setTplLabel('');
    setTplAmountRm('');
    setTplParticipants(defaultParticipantIds);
    setTplAlsoApply(true);
    setTplError(null);
    setFixedModalOpen(true);
  };

  const openEditTemplate = (tpl: FixedBillTemplate) => {
    setEditingTemplate(tpl);
    setTplLabel(tpl.label);
    setTplAmountRm(senToEditableRm(tpl.amountSen));
    setTplParticipants(tpl.participantIds);
    setTplAlsoApply(false);
    setTplError(null);
    setFixedModalOpen(true);
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setTplError(null);
    const amountSen = parseRmInputToSen(tplAmountRm, false);
    if (!tplLabel.trim()) {
      setTplError('Enter a bill name (for example, WiFi).');
      return;
    }
    if (amountSen === null || amountSen <= 0) {
      setTplError('Enter a valid monthly RM amount.');
      return;
    }
    if (tplParticipants.length === 0) {
      setTplError('Select at least one housemate to share this bill.');
      return;
    }

    setSavingTpl(true);
    try {
      if (editingTemplate) {
        await updateFixedBill(editingTemplate.id, {
          label: tplLabel.trim(),
          amountSen,
          participantIds: tplParticipants,
        });
        setToast(`Updated recurring template "${tplLabel.trim()}".`);
      } else {
        const created = await createFixedBill({
          label: tplLabel.trim(),
          amountSen,
          participantIds: tplParticipants,
          active: true,
        });
        if (tplAlsoApply && activeCycle) {
          await createBillItem(activeCycle.id, {
            type: 'fixed_shared',
            label: created.label,
            totalAmountSen: created.amountSen,
            participantIds: created.participantIds,
            templateId: created.id,
          });
        }
        setToast(`Added recurring bill "${created.label}".`);
      }
      setFixedModalOpen(false);
    } catch (err) {
      setTplError(extractErrorMessage(err, 'Failed to save recurring bill template.'));
    } finally {
      setSavingTpl(false);
    }
  };

  const handleDeleteTemplate = async (tpl: FixedBillTemplate) => {
    if (!window.confirm(`Delete recurring template "${tpl.label}"? Existing monthly bills will not be deleted.`)) {
      return;
    }
    setBusyId(tpl.id);
    setGlobalError(null);
    try {
      await deleteFixedBill(tpl.id);
      setToast(`Deleted template "${tpl.label}".`);
    } catch (err) {
      setGlobalError(extractErrorMessage(err, 'Failed to delete template.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleApplyTemplateToMonth = async (tpl: FixedBillTemplate) => {
    if (!activeCycle) return;
    setBusyId(`apply-${tpl.id}`);
    setGlobalError(null);
    try {
      const existing = fixedMonthBills.find((b) => b.templateId === tpl.id);
      if (existing) {
        await updateBillItem(activeCycle.id, existing.id, {
          label: tpl.label,
          totalAmountSen: tpl.amountSen,
          participantIds: tpl.participantIds,
        });
        setToast(`Synced "${tpl.label}" into ${activeCycle.label}.`);
      } else {
        await createBillItem(activeCycle.id, {
          type: 'fixed_shared',
          label: tpl.label,
          totalAmountSen: tpl.amountSen,
          participantIds: tpl.participantIds,
          templateId: tpl.id,
        });
        setToast(`Applied "${tpl.label}" to ${activeCycle.label}.`);
      }
    } catch (err) {
      setGlobalError(extractErrorMessage(err, 'Failed to apply template to this month.'));
    } finally {
      setBusyId(null);
    }
  };

  // ============================================================================
  // 2. Variable & Fixed-Instance Monthly Bill Handlers
  // ============================================================================
  const openAddSharedBill = (
    kind: 'variable_shared' | 'fixed_shared',
    presetLabel = '',
  ) => {
    setSharedModalKind(kind);
    setEditingSharedBill(null);
    setSharedLabel(presetLabel);
    setSharedAmountRm('');
    setSharedParticipants(defaultParticipantIds);
    setSharedOverridesOpen(false);
    setSharedOverridesRm({});
    setSharedProofFile(null);
    setSharedRemoveProof(false);
    setSharedError(null);
    setSharedModalOpen(true);
  };

  const openEditSharedBill = (bill: BillItem) => {
    setSharedModalKind(bill.type === 'fixed_shared' ? 'fixed_shared' : 'variable_shared');
    setEditingSharedBill(bill);
    setSharedLabel(bill.label);
    setSharedAmountRm(senToEditableRm(bill.totalAmountSen));
    setSharedParticipants(bill.participantIds);
    const overridesMap: Record<string, string> = {};
    if (bill.manualOverrides) {
      for (const [tid, sen] of Object.entries(bill.manualOverrides)) {
        overridesMap[tid] = senToEditableRm(sen);
      }
    }
    setSharedOverridesRm(overridesMap);
    setSharedOverridesOpen(Object.keys(overridesMap).length > 0);
    setSharedProofFile(null);
    setSharedRemoveProof(false);
    setSharedError(null);
    setSharedModalOpen(true);
  };

  const handleSelectSharedProof = async (file: File | undefined) => {
    if (!file) return;
    setSharedError(null);
    setPreparingSharedProof(true);
    try {
      const prepared = await prepareReceiptForUpload(file);
      setSharedProofFile({
        payload: {
          fileName: prepared.fileName,
          mimeType: prepared.mimeType,
          fileBase64: prepared.base64,
        },
        sizeBytes: prepared.sizeBytes,
      });
      setSharedRemoveProof(false);
    } catch (err) {
      setSharedError(extractErrorMessage(err, 'Could not process the selected file.'));
    } finally {
      setPreparingSharedProof(false);
      if (sharedFileRef.current) sharedFileRef.current.value = '';
    }
  };

  const handleSaveSharedBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCycle) return;
    setSharedError(null);

    const totalAmountSen = parseRmInputToSen(sharedAmountRm, false);
    if (!sharedLabel.trim()) {
      setSharedError('Enter a bill name (for example, Electric or Water).');
      return;
    }
    if (totalAmountSen === null || totalAmountSen <= 0) {
      setSharedError('Enter a valid total bill amount in RM.');
      return;
    }
    if (sharedParticipants.length === 0) {
      setSharedError('Select at least one participant.');
      return;
    }

    const manualOverrides: Record<string, Sen> = {};
    for (const [tid, raw] of Object.entries(sharedOverridesRm)) {
      if (!raw.trim()) continue;
      const parsed = parseRmInputToSen(raw, false);
      if (parsed === null) {
        setSharedError(`Invalid override amount for ${tenantsById[tid]?.name ?? 'tenant'}.`);
        return;
      }
      manualOverrides[tid] = parsed;
    }

    setSavingShared(true);
    try {
      if (editingSharedBill) {
        await updateBillItem(activeCycle.id, editingSharedBill.id, {
          label: sharedLabel.trim(),
          totalAmountSen,
          participantIds: sharedParticipants,
          manualOverrides,
          billProof: sharedProofFile ? sharedProofFile.payload : undefined,
          removeBillProof: sharedRemoveProof || undefined,
        });
        setToast(`Updated "${sharedLabel.trim()}".`);
      } else {
        await createBillItem(activeCycle.id, {
          type: sharedModalKind,
          label: sharedLabel.trim(),
          totalAmountSen,
          participantIds: sharedParticipants,
          manualOverrides: Object.keys(manualOverrides).length > 0 ? manualOverrides : undefined,
          billProof: sharedProofFile ? sharedProofFile.payload : undefined,
        });
        setToast(`Added "${sharedLabel.trim()}" to ${activeCycle.label}.`);
      }
      setSharedModalOpen(false);
    } catch (err) {
      setSharedError(extractErrorMessage(err, 'Failed to save bill.'));
    } finally {
      setSavingShared(false);
    }
  };

  // ============================================================================
  // 3. Misc Charges, Credits & Upfront Reimbursements Handlers
  // ============================================================================
  const openAddMiscModal = (mode: MiscSplitMode = 'equal', targetTenantId?: string) => {
    setEditingMiscBill(null);
    setMiscMode(mode);
    setMiscLabel('');
    setMiscAmountRm('');
    setMiscSign('charge');
    setMiscParticipants(defaultParticipantIds);
    setMiscTargetTenantId(targetTenantId || activeTenants[0]?.id || '');
    setMiscPaidByTenantId(activeTenants[0]?.id || '');
    setMiscCreditsDeposit(false);
    setMiscProofFile(null);
    setMiscRemoveProof(false);
    setMiscError(null);
    setMiscModalOpen(true);
  };

  const openEditMiscModal = (bill: BillItem) => {
    const resolvedMode: MiscSplitMode =
      bill.splitMode ??
      (bill.paidByTenantId
        ? 'reimbursement'
        : bill.tenantId && bill.participantIds.length === 0
          ? 'individual'
          : 'equal');
    setEditingMiscBill(bill);
    setMiscMode(resolvedMode);
    setMiscLabel(bill.label);
    const isNegative = bill.totalAmountSen < 0;
    setMiscSign(isNegative ? 'credit' : 'charge');
    setMiscAmountRm(senToEditableRm(Math.abs(bill.totalAmountSen)));
    setMiscParticipants(bill.participantIds);
    setMiscTargetTenantId(bill.tenantId || activeTenants[0]?.id || '');
    setMiscPaidByTenantId(bill.paidByTenantId || activeTenants[0]?.id || '');
    setMiscCreditsDeposit(Boolean(bill.creditsDeposit));
    setMiscProofFile(null);
    setMiscRemoveProof(false);
    setMiscError(null);
    setMiscModalOpen(true);
  };

  const handleSelectMiscProof = async (file: File | undefined) => {
    if (!file) return;
    setMiscError(null);
    setPreparingMiscProof(true);
    try {
      const prepared = await prepareReceiptForUpload(file);
      setMiscProofFile({
        payload: {
          fileName: prepared.fileName,
          mimeType: prepared.mimeType,
          fileBase64: prepared.base64,
        },
        sizeBytes: prepared.sizeBytes,
      });
      setMiscRemoveProof(false);
    } catch (err) {
      setMiscError(extractErrorMessage(err, 'Could not process attachment.'));
    } finally {
      setPreparingMiscProof(false);
      if (miscFileRef.current) miscFileRef.current.value = '';
    }
  };

  const handleSaveMiscBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCycle) return;
    setMiscError(null);

    if (!miscLabel.trim()) {
      setMiscError('Enter a clear description (e.g. main door+locker, TV delivery, or adjustment).');
      return;
    }

    // Support both explicit +/- toggle and typing "-6.60" directly in individual mode
    const rawParsed = parseRmInputToSen(miscAmountRm, miscMode === 'individual');
    if (rawParsed === null || rawParsed === 0) {
      setMiscError('Enter a non-zero RM amount.');
      return;
    }

    let signedTotalSen = Math.abs(rawParsed);
    if (miscMode === 'individual') {
      if (rawParsed < 0) {
        signedTotalSen = rawParsed;
      } else {
        signedTotalSen = miscSign === 'credit' ? -Math.abs(rawParsed) : Math.abs(rawParsed);
      }
    }

    if (miscMode === 'equal' && miscParticipants.length === 0) {
      setMiscError('Select at least one housemate to split among.');
      return;
    }
    if (miscMode === 'reimbursement') {
      if (!miscPaidByTenantId) {
        setMiscError('Select who paid upfront.');
        return;
      }
      if (miscParticipants.length === 0) {
        setMiscError('Select at least one housemate to split this purchase among.');
        return;
      }
    }
    if (miscMode === 'individual' && !miscTargetTenantId) {
      setMiscError('Select the housemate for this charge or credit.');
      return;
    }

    setSavingMisc(true);
    try {
      const payload = {
        type: 'misc' as const,
        label: miscLabel.trim(),
        totalAmountSen: signedTotalSen,
        splitMode: miscMode,
        participantIds: miscMode === 'individual' ? [] : miscParticipants,
        tenantId: miscMode === 'individual' ? miscTargetTenantId : null,
        paidByTenantId: miscMode === 'reimbursement' ? miscPaidByTenantId : null,
        creditsDeposit: miscMode === 'individual' ? miscCreditsDeposit : false,
        billProof: miscProofFile ? miscProofFile.payload : undefined,
      };

      if (editingMiscBill) {
        await updateBillItem(activeCycle.id, editingMiscBill.id, {
          ...payload,
          removeBillProof: miscRemoveProof || undefined,
        });
        setToast(`Updated "${miscLabel.trim()}".`);
      } else {
        await createBillItem(activeCycle.id, payload);
        setToast(`Added "${miscLabel.trim()}" to ${activeCycle.label}.`);
      }
      setMiscModalOpen(false);
    } catch (err) {
      setMiscError(extractErrorMessage(err, 'Failed to save misc item.'));
    } finally {
      setSavingMisc(false);
    }
  };

  // ============================================================================
  // 4. Delete Bill Item & Inline Rent Editing
  // ============================================================================
  const handleDeleteBillItem = async (bill: BillItem) => {
    if (!activeCycle) return;
    if (!window.confirm(`Remove "${bill.label}" from ${activeCycle.label}?`)) return;
    setBusyId(bill.id);
    setGlobalError(null);
    try {
      await deleteBillItem(activeCycle.id, bill.id);
      setToast(`Removed "${bill.label}".`);
    } catch (err) {
      setGlobalError(extractErrorMessage(err, 'Failed to remove bill item.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveRentInline = async (bill: BillItem) => {
    if (!activeCycle) return;
    const sen = parseRmInputToSen(editingRentRm, false);
    if (sen === null) return;
    setBusyId(bill.id);
    setGlobalError(null);
    try {
      await updateBillItem(activeCycle.id, bill.id, { totalAmountSen: sen });
      setEditingRentId(null);
      setToast(`Updated rent for ${bill.tenantId ? tenantsById[bill.tenantId]?.name ?? 'tenant' : bill.label}.`);
    } catch (err) {
      setGlobalError(extractErrorMessage(err, 'Failed to update rent amount.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncMissingRentLines = async () => {
    if (!activeCycle) return;
    const existingTenantIds = new Set(rentBills.map((r) => r.tenantId).filter(Boolean));
    const missingTenants = activeTenants.filter(
      (t) => t.baseRentSen > 0 && !existingTenantIds.has(t.id),
    );
    if (missingTenants.length === 0) {
      setToast('All active tenants already have rent lines in this month.');
      return;
    }

    setSyncingRent(true);
    setGlobalError(null);
    try {
      for (const tenant of missingTenants) {
        await createBillItem(activeCycle.id, {
          type: 'rent',
          label: 'rent',
          totalAmountSen: tenant.baseRentSen,
          tenantId: tenant.id,
          participantIds: [],
        });
      }
      setToast(`Added rent lines for ${missingTenants.length} tenant(s).`);
    } catch (err) {
      setGlobalError(extractErrorMessage(err, 'Failed to sync rent lines.'));
    } finally {
      setSyncingRent(false);
    }
  };

  // ============================================================================
  // Live Split Previews inside Modals
  // ============================================================================
  const tplPreview = useMemo(() => {
    const sen = parseRmInputToSen(tplAmountRm, false);
    if (!sen || tplParticipants.length === 0) return null;
    const shares = calculateEqualSplit(sen, tplParticipants, cycleRounding);
    const roundingInfo = describeRoundingEffect(sen, tplParticipants.length, cycleRounding);
    return { shares, roundingInfo };
  }, [tplAmountRm, tplParticipants, cycleRounding]);

  const sharedPreview = useMemo(() => {
    const sen = parseRmInputToSen(sharedAmountRm, false);
    if (!sen || sharedParticipants.length === 0) return null;
    const overrides: Record<string, Sen> = {};
    for (const [tid, raw] of Object.entries(sharedOverridesRm)) {
      const parsed = parseRmInputToSen(raw, false);
      if (parsed !== null) overrides[tid] = parsed;
    }
    const shares = calculateEqualSplit(
      sen,
      sharedParticipants,
      cycleRounding,
      Object.keys(overrides).length > 0 ? overrides : undefined,
    );
    const roundingInfo = describeRoundingEffect(sen, sharedParticipants.length, cycleRounding);
    return { shares, roundingInfo };
  }, [sharedAmountRm, sharedParticipants, sharedOverridesRm, cycleRounding]);

  const miscPreview = useMemo(() => {
    const raw = parseRmInputToSen(miscAmountRm, miscMode === 'individual');
    if (raw === null || raw === 0) return null;

    if (miscMode === 'equal') {
      if (miscParticipants.length === 0) return null;
      const absSen = Math.abs(raw);
      return {
        mode: 'equal' as const,
        shares: calculateEqualSplit(absSen, miscParticipants, cycleRounding),
        roundingInfo: describeRoundingEffect(absSen, miscParticipants.length, cycleRounding),
      };
    }

    if (miscMode === 'reimbursement') {
      if (!miscPaidByTenantId || miscParticipants.length === 0) return null;
      const absSen = Math.abs(raw);
      return {
        mode: 'reimbursement' as const,
        shares: calculateReimbursementSplit(
          absSen,
          miscParticipants,
          miscPaidByTenantId,
          cycleRounding,
        ),
        roundingInfo: describeRoundingEffect(absSen, miscParticipants.length, cycleRounding),
      };
    }

    if (!miscTargetTenantId) return null;
    const signed = raw < 0 ? raw : miscSign === 'credit' ? -Math.abs(raw) : Math.abs(raw);
    return {
      mode: 'individual' as const,
      shares: { [miscTargetTenantId]: signed },
      roundingInfo: null,
    };
  }, [
    miscAmountRm,
    miscMode,
    miscParticipants,
    miscPaidByTenantId,
    miscTargetTenantId,
    miscSign,
    cycleRounding,
  ]);

  if (!activeCycle) {
    return (
      <div className="rounded-xl border border-zinc-200 bg-white px-6 py-10 text-center text-sm text-zinc-500">
        Select or create a billing month to manage bills.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {toast && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{toast}</span>
          </div>
          <button type="button" onClick={() => setToast(null)} className="hover:underline">
            Dismiss
          </button>
        </div>
      )}

      {globalError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-800"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{globalError}</span>
          </div>
          <button type="button" onClick={() => setGlobalError(null)} className="hover:underline">
            Dismiss
          </button>
        </div>
      )}

      {/* ==================================================================== */}
      {/* BLOCK 1: Fixed Shared Bills (Recurring Templates + Month Instances) */}
      {/* ==================================================================== */}
      <section className="rounded-xl border border-zinc-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-100 text-zinc-700">
              <Repeat className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-900">
                Fixed Shared Bills (Recurring Templates)
              </h2>
              <p className="text-xs text-zinc-500">
                Monthly recurring bills like WiFi — toggle participants and apply in 1 click
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={openAddTemplate}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-zinc-900 px-3 text-xs font-medium text-white hover:bg-zinc-800"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Recurring Bill
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-4">
          {fixedBills.length === 0 ? (
            <p className="rounded-lg border border-dashed border-zinc-200 px-4 py-6 text-center text-xs text-zinc-500">
              No recurring shared templates yet (e.g. WiFi RM 100/mo).
            </p>
          ) : (
            <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200">
              {fixedBills.map((tpl) => {
                const appliedBill = fixedMonthBills.find((b) => b.templateId === tpl.id);
                const roundingInfo = describeRoundingEffect(
                  tpl.amountSen,
                  tpl.participantIds.length,
                  tpl.roundingMode ?? cycleRounding,
                );
                const isBusy = busyId === tpl.id || busyId === `apply-${tpl.id}`;

                return (
                  <div
                    key={tpl.id}
                    className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-zinc-900">{tpl.label}</span>
                        <span className="text-sm font-semibold text-zinc-900 tabular-money">
                          <MoneyText sen={tpl.amountSen} />
                        </span>
                        {roundingInfo && (
                          <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-700 tabular-money">
                            {formatCompactRm(roundingInfo.roundedSen)} / pax
                          </span>
                        )}
                        {roundingInfo?.wasRounded && (
                          <span className="text-[11px] text-amber-700">
                            ({roundingInfo.hint})
                          </span>
                        )}
                        {roundingInfo && !roundingInfo.wasRounded && roundingInfo.hint.includes('kept') && (
                          <span className="text-[11px] text-emerald-700">
                            ({roundingInfo.hint})
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {tpl.participantIds.map((pid) => (
                          <span
                            key={pid}
                            className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[11px] text-zinc-700"
                          >
                            {tenantsById[pid]?.name ?? 'Tenant'}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleApplyTemplateToMonth(tpl)}
                        disabled={isBusy}
                        className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                          appliedBill
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                            : 'border-zinc-900 bg-zinc-900 text-white hover:bg-zinc-800'
                        }`}
                      >
                        {busyId === `apply-${tpl.id}` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {appliedBill ? 'Sync This Month' : 'Apply to This Month'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => openEditTemplate(tpl)}
                        className="inline-flex min-h-[36px] items-center rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteTemplate(tpl)}
                        disabled={isBusy}
                        className="inline-flex min-h-[36px] items-center rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                        aria-label={`Delete ${tpl.label}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* This Month's Applied Fixed Bill Instances */}
          {fixedMonthBills.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Active in {activeCycle.label}
              </p>
              <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-zinc-50/40">
                {fixedMonthBills.map((bill) => {
                  const roundingInfo = describeRoundingEffect(
                    bill.totalAmountSen,
                    bill.participantIds.length,
                    bill.roundingMode ?? cycleRounding,
                  );
                  return (
                    <div
                      key={bill.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-zinc-900">{bill.label}</span>
                        <span className="font-medium text-zinc-700 tabular-money">
                          <MoneyText sen={bill.totalAmountSen} /> ÷ {bill.participantIds.length}
                        </span>
                        {roundingInfo && (
                          <span className="text-zinc-500 tabular-money">
                            = {formatCompactRm(roundingInfo.roundedSen)} / pax
                          </span>
                        )}
                        {bill.manualOverrides && Object.keys(bill.manualOverrides).length > 0 && (
                          <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                            Custom overrides
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditSharedBill(bill)}
                          className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                        >
                          Edit Month Copy
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteBillItem(bill)}
                          disabled={busyId === bill.id}
                          className="rounded-lg border border-zinc-200 bg-white p-1.5 text-zinc-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                          aria-label={`Remove ${bill.label}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ==================================================================== */}
      {/* BLOCK 2: Variable Monthly Bills (Electric / Water + Bill Proof)     */}
      {/* ==================================================================== */}
      <section className="rounded-xl border border-zinc-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-100 text-zinc-700">
              <Zap className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-900">
                Variable Monthly Bills — {activeCycle.label}
              </h2>
              <p className="text-xs text-zinc-500">
                Electric, water, or metered utilities with optional PNG/PDF bill proof
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => openAddSharedBill('variable_shared', 'electric')}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
            >
              + Electric
            </button>
            <button
              type="button"
              onClick={() => openAddSharedBill('variable_shared', 'water')}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
            >
              + Water
            </button>
            <button
              type="button"
              onClick={() => openAddSharedBill('variable_shared', '')}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-zinc-900 px-3 text-xs font-medium text-white hover:bg-zinc-800"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Utility Bill
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          {variableBills.length === 0 ? (
            <p className="rounded-lg border border-dashed border-zinc-200 px-4 py-6 text-center text-xs text-zinc-500">
              No variable utility bills added for {activeCycle.label} yet.
            </p>
          ) : (
            <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200">
              {variableBills.map((bill) => {
                const roundingInfo = describeRoundingEffect(
                  bill.totalAmountSen,
                  bill.participantIds.length,
                  bill.roundingMode ?? cycleRounding,
                );
                return (
                  <div
                    key={bill.id}
                    className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-zinc-900">{bill.label}</span>
                        <span className="text-sm font-semibold text-zinc-900 tabular-money">
                          <MoneyText sen={bill.totalAmountSen} />
                        </span>
                        {roundingInfo && (
                          <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-700 tabular-money">
                            {formatCompactRm(roundingInfo.roundedSen)} / pax ({bill.participantIds.length})
                          </span>
                        )}
                        {roundingInfo?.wasRounded && (
                          <span className="text-[11px] text-amber-700">({roundingInfo.hint})</span>
                        )}
                        {bill.billProofFileId && (
                          <button
                            type="button"
                            onClick={() =>
                              setViewingProof({
                                fileId: bill.billProofFileId!,
                                fileName: bill.billProofName ?? `${bill.label} bill`,
                                mimeType: bill.billProofMimeType,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100"
                          >
                            <FileText className="h-3 w-3" />
                            View Proof
                          </button>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {bill.participantIds.map((pid) => {
                          const hasOverride =
                            bill.manualOverrides &&
                            Object.prototype.hasOwnProperty.call(bill.manualOverrides, pid);
                          return (
                            <span
                              key={pid}
                              className={`rounded-md border px-2 py-0.5 text-[11px] ${
                                hasOverride
                                  ? 'border-amber-200 bg-amber-50 text-amber-800'
                                  : 'border-zinc-200 bg-zinc-50 text-zinc-700'
                              }`}
                            >
                              {tenantsById[pid]?.name ?? 'Tenant'}
                              {hasOverride && ` (${formatCompactRm(bill.manualOverrides![pid])})`}
                            </span>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEditSharedBill(bill)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteBillItem(bill)}
                        disabled={busyId === bill.id}
                        className="inline-flex min-h-[36px] items-center rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                        aria-label={`Delete ${bill.label}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* ==================================================================== */}
      {/* BLOCK 3: Misc Charges, Credits & Upfront Reimbursements             */}
      {/* ==================================================================== */}
      <section className="rounded-xl border border-zinc-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-100 text-zinc-700">
              <ArrowRightLeft className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-900">
                Misc Charges, Credits &amp; Upfront Reimbursements
              </h2>
              <p className="text-xs text-zinc-500">
                Split equally, reimburse a housemate who paid first, or adjust 1 tenant
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => openAddMiscModal('equal')}
              className="inline-flex min-h-[36px] items-center rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
            >
              + Split Equally
            </button>
            <button
              type="button"
              onClick={() => openAddMiscModal('reimbursement')}
              className="inline-flex min-h-[36px] items-center rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
            >
              + Someone Paid First
            </button>
            <button
              type="button"
              onClick={() => openAddMiscModal('individual')}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-zinc-900 px-3 text-xs font-medium text-white hover:bg-zinc-800"
            >
              <Plus className="h-3.5 w-3.5" />
              Individual Charge / Credit
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          {miscBills.length === 0 ? (
            <p className="rounded-lg border border-dashed border-zinc-200 px-4 py-6 text-center text-xs text-zinc-500">
              No misc charges, credits, or reimbursements in {activeCycle.label}.
            </p>
          ) : (
            <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200">
              {miscBills.map((bill) => {
                const resolvedMode: MiscSplitMode =
                  bill.splitMode ??
                  (bill.paidByTenantId
                    ? 'reimbursement'
                    : bill.tenantId && bill.participantIds.length === 0
                      ? 'individual'
                      : 'equal');
                const payerName = bill.paidByTenantId
                  ? tenantsById[bill.paidByTenantId]?.name ?? 'Housemate'
                  : null;
                const targetName = bill.tenantId
                  ? tenantsById[bill.tenantId]?.name ?? 'Tenant'
                  : null;

                return (
                  <div
                    key={bill.id}
                    className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-zinc-900">{bill.label}</span>
                        <span
                          className={`text-sm font-semibold tabular-money ${
                            bill.totalAmountSen < 0 ? 'text-emerald-700' : 'text-zinc-900'
                          }`}
                        >
                          <MoneyText
                            sen={bill.totalAmountSen}
                            signed={resolvedMode === 'individual'}
                          />
                        </span>
                        <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600">
                          {resolvedMode === 'reimbursement'
                            ? `Paid first by ${payerName}`
                            : resolvedMode === 'individual'
                              ? targetName ?? 'Individual'
                              : `Split ÷ ${bill.participantIds.length}`}
                        </span>
                        {bill.isCarryOver && (
                          <span className="rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                            Carry-over
                          </span>
                        )}
                        {bill.creditsDeposit && (
                          <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                            Credits Deposit
                          </span>
                        )}
                        {bill.billProofFileId && (
                          <button
                            type="button"
                            onClick={() =>
                              setViewingProof({
                                fileId: bill.billProofFileId!,
                                fileName: bill.billProofName ?? bill.label,
                                mimeType: bill.billProofMimeType,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700"
                          >
                            <FileText className="h-3 w-3" />
                            Proof
                          </button>
                        )}
                      </div>

                      {resolvedMode === 'reimbursement' && bill.paidByTenantId && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {Object.entries(
                            calculateReimbursementSplit(
                              bill.totalAmountSen,
                              bill.participantIds,
                              bill.paidByTenantId,
                              bill.roundingMode ?? cycleRounding,
                            ),
                          ).map(([tid, shareSen]) => (
                            <span
                              key={tid}
                              className={`rounded-md border px-2 py-0.5 text-[11px] tabular-money ${
                                shareSen < 0
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                  : 'border-zinc-200 bg-zinc-50 text-zinc-700'
                              }`}
                            >
                              {tenantsById[tid]?.name ?? 'Tenant'}:{' '}
                              <MoneyText sen={shareSen} signed />
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEditMiscModal(bill)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteBillItem(bill)}
                        disabled={busyId === bill.id}
                        className="inline-flex min-h-[36px] items-center rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                        aria-label={`Delete ${bill.label}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* ==================================================================== */}
      {/* BLOCK 4: Rent Lines for This Month (Inline Editable)                */}
      {/* ==================================================================== */}
      <section className="rounded-xl border border-zinc-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-100 text-zinc-700">
              <Home className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-900">
                Rent Lines — {activeCycle.label}
              </h2>
              <p className="text-xs text-zinc-500">
                Per-tenant monthly room rent (editable for prorated months)
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSyncMissingRentLines}
            disabled={syncingRent}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
          >
            {syncingRent ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Receipt className="h-3.5 w-3.5" />
            )}
            <span>Sync from Active Tenants</span>
          </button>
        </div>

        <div className="p-4 sm:p-5">
          {rentBills.length === 0 ? (
            <p className="rounded-lg border border-dashed border-zinc-200 px-4 py-6 text-center text-xs text-zinc-500">
              No rent lines yet. Click &quot;Sync from Active Tenants&quot; to populate them.
            </p>
          ) : (
            <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200">
              {rentBills.map((bill) => {
                const tenant = bill.tenantId ? tenantsById[bill.tenantId] : null;
                const isEditing = editingRentId === bill.id;
                return (
                  <div
                    key={bill.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm font-medium text-zinc-900">
                        {tenant?.name ?? bill.label}
                      </span>
                      {tenant?.roomLabel && (
                        <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-600">
                          {tenant.roomLabel}
                        </span>
                      )}
                      {tenant?.isHouseLead && (
                        <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600">
                          House Lead
                        </span>
                      )}
                    </div>

                    {isEditing ? (
                      <div className="flex items-center gap-2">
                        <div className="relative w-32">
                          <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-zinc-400">
                            RM
                          </span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={editingRentRm}
                            onChange={(e) => setEditingRentRm(e.target.value)}
                            className="min-h-[34px] w-full rounded-lg border border-zinc-900 bg-white pl-8 pr-2.5 text-right text-sm tabular-money focus:outline-none"
                            autoFocus
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => handleSaveRentInline(bill)}
                          disabled={busyId === bill.id}
                          className="min-h-[34px] rounded-lg bg-zinc-900 px-3 text-xs font-medium text-white hover:bg-zinc-800"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingRentId(null)}
                          className="min-h-[34px] rounded-lg border border-zinc-200 px-2.5 text-xs text-zinc-600 hover:bg-zinc-50"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-zinc-900 tabular-money">
                          <MoneyText sen={bill.totalAmountSen} />
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingRentId(bill.id);
                            setEditingRentRm(senToEditableRm(bill.totalAmountSen));
                          }}
                          className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteBillItem(bill)}
                          disabled={busyId === bill.id}
                          className="rounded-lg border border-zinc-200 bg-white p-1.5 text-zinc-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
                          aria-label="Remove rent line"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* ==================================================================== */}
      {/* MODAL 1: Fixed Recurring Template Add / Edit                         */}
      {/* ==================================================================== */}
      <ModalSheet
        open={fixedModalOpen}
        onClose={() => setFixedModalOpen(false)}
        title={editingTemplate ? 'Edit Recurring Shared Bill' : 'Add Recurring Shared Bill'}
        subtitle="Automatically splits equally among selected participants each month."
        maxWidthClass="sm:max-w-lg"
      >
        <form onSubmit={handleSaveTemplate} className="space-y-4">
          {tplError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{tplError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="tpl-label" className="block text-xs font-medium text-zinc-700">
                Bill Name
              </label>
              <input
                id="tpl-label"
                type="text"
                value={tplLabel}
                onChange={(e) => setTplLabel(e.target.value)}
                placeholder="e.g. wifi"
                required
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="tpl-amount" className="block text-xs font-medium text-zinc-700">
                Total Monthly Amount (RM)
              </label>
              <div className="relative mt-1.5">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-zinc-400">
                  RM
                </span>
                <input
                  id="tpl-amount"
                  type="text"
                  inputMode="decimal"
                  value={tplAmountRm}
                  onChange={(e) => setTplAmountRm(e.target.value)}
                  placeholder="100.00"
                  required
                  className="min-h-[42px] w-full rounded-xl border border-zinc-200 pl-9 pr-3 text-sm font-medium tabular-money focus:border-zinc-900 focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div>
            <p className="text-xs font-medium text-zinc-700">Split Among</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {activeTenants.map((tenant) => {
                const selected = tplParticipants.includes(tenant.id);
                return (
                  <button
                    key={tenant.id}
                    type="button"
                    onClick={() => setTplParticipants((prev) => toggleChip(prev, tenant.id))}
                    className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${
                      selected
                        ? 'border-zinc-900 bg-zinc-900 text-white'
                        : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
                    }`}
                  >
                    {selected && <Check className="h-3.5 w-3.5" />}
                    <span>{tenant.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {tplPreview?.roundingInfo && (
            <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-xs">
              <div className="flex items-center justify-between font-medium text-zinc-900">
                <span>Live Share Preview ({tplParticipants.length} pax)</span>
                <span className="tabular-money">
                  {formatRm(tplPreview.roundingInfo.roundedSen)} / pax
                </span>
              </div>
              <p
                className={`mt-1 text-[11px] ${
                  tplPreview.roundingInfo.wasRounded ? 'text-amber-700' : 'text-emerald-700'
                }`}
              >
                {tplPreview.roundingInfo.hint}
              </p>
            </div>
          )}

          {!editingTemplate && activeCycle && (
            <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-700">
              <input
                type="checkbox"
                checked={tplAlsoApply}
                onChange={(e) => setTplAlsoApply(e.target.checked)}
                className="h-4 w-4 rounded border-zinc-300 accent-zinc-900"
              />
              <span>Also apply immediately to {activeCycle.label}</span>
            </label>
          )}

          <div className="flex justify-end gap-2 border-t border-zinc-100 pt-3">
            <button
              type="button"
              onClick={() => setFixedModalOpen(false)}
              className="min-h-[42px] rounded-xl border border-zinc-200 px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingTpl}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
            >
              {savingTpl && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{savingTpl ? 'Saving...' : 'Save Template'}</span>
            </button>
          </div>
        </form>
      </ModalSheet>

      {/* ==================================================================== */}
      {/* MODAL 2: Variable / Fixed-Instance Bill Add / Edit + Utility Proof   */}
      {/* ==================================================================== */}
      <ModalSheet
        open={sharedModalOpen}
        onClose={() => setSharedModalOpen(false)}
        title={
          editingSharedBill
            ? `Edit ${editingSharedBill.label}`
            : sharedModalKind === 'fixed_shared'
              ? 'Add Fixed Bill for This Month'
              : 'Add Variable Monthly Bill'
        }
        subtitle={`For ${activeCycle.label}. Attach optional PNG/PDF bill proof so everyone can verify.`}
        maxWidthClass="sm:max-w-lg"
      >
        <form onSubmit={handleSaveSharedBill} className="space-y-4">
          {sharedError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{sharedError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="shared-label" className="block text-xs font-medium text-zinc-700">
                Bill Label
              </label>
              <input
                id="shared-label"
                type="text"
                value={sharedLabel}
                onChange={(e) => setSharedLabel(e.target.value)}
                placeholder="e.g. electric"
                required
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="shared-amount" className="block text-xs font-medium text-zinc-700">
                Total Bill Amount (RM)
              </label>
              <div className="relative mt-1.5">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-zinc-400">
                  RM
                </span>
                <input
                  id="shared-amount"
                  type="text"
                  inputMode="decimal"
                  value={sharedAmountRm}
                  onChange={(e) => setSharedAmountRm(e.target.value)}
                  placeholder="83.20"
                  required
                  className="min-h-[42px] w-full rounded-xl border border-zinc-200 pl-9 pr-3 text-sm font-medium tabular-money focus:border-zinc-900 focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div>
            <p className="text-xs font-medium text-zinc-700">Split Among</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {allTenantsSorted
                .filter((t) => t.status === 'active' || sharedParticipants.includes(t.id))
                .map((tenant) => {
                  const selected = sharedParticipants.includes(tenant.id);
                  return (
                    <button
                      key={tenant.id}
                      type="button"
                      onClick={() =>
                        setSharedParticipants((prev) => toggleChip(prev, tenant.id))
                      }
                      className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${
                        selected
                          ? 'border-zinc-900 bg-zinc-900 text-white'
                          : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
                      }`}
                    >
                      {selected && <Check className="h-3.5 w-3.5" />}
                      <span>{tenant.name}</span>
                    </button>
                  );
                })}
            </div>
          </div>

          {/* Live Per-Person Preview */}
          {sharedPreview && (
            <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-xs space-y-2">
              <div className="flex items-center justify-between font-medium text-zinc-900">
                <span>Live Split Preview</span>
                {sharedPreview.roundingInfo && (
                  <span className="tabular-money">
                    {formatRm(sharedPreview.roundingInfo.roundedSen)} / pax
                  </span>
                )}
              </div>
              {sharedPreview.roundingInfo && (
                <p
                  className={`text-[11px] ${
                    sharedPreview.roundingInfo.wasRounded ? 'text-amber-700' : 'text-emerald-700'
                  }`}
                >
                  {sharedPreview.roundingInfo.hint}
                </p>
              )}
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(sharedPreview.shares).map(([tid, sen]) => (
                  <span
                    key={tid}
                    className="rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-[11px] text-zinc-700 tabular-money"
                  >
                    {tenantsById[tid]?.name ?? 'Tenant'}: {formatRm(sen)}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Optional Per-Tenant Manual Override */}
          <div className="rounded-xl border border-zinc-200">
            <button
              type="button"
              onClick={() => setSharedOverridesOpen((v) => !v)}
              className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
            >
              <span className="inline-flex items-center gap-1.5">
                <SlidersHorizontal className="h-3.5 w-3.5 text-zinc-500" />
                Per-tenant manual overrides (optional)
              </span>
              <span className="text-zinc-400">{sharedOverridesOpen ? 'Hide' : 'Show'}</span>
            </button>
            {sharedOverridesOpen && (
              <div className="space-y-2 border-t border-zinc-100 p-3.5">
                <p className="text-[11px] text-zinc-500">
                  Leave blank to use the automatic equal split.
                </p>
                {sharedParticipants.map((tid) => (
                  <div key={tid} className="flex items-center justify-between gap-3">
                    <span className="text-xs font-medium text-zinc-800">
                      {tenantsById[tid]?.name ?? 'Tenant'}
                    </span>
                    <div className="relative w-32">
                      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] text-zinc-400">
                        RM
                      </span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={sharedOverridesRm[tid] ?? ''}
                        onChange={(e) =>
                          setSharedOverridesRm((prev) => ({ ...prev, [tid]: e.target.value }))
                        }
                        placeholder="Auto"
                        className="min-h-[36px] w-full rounded-lg border border-zinc-200 bg-white pl-8 pr-2.5 text-right text-xs tabular-money focus:border-zinc-900 focus:outline-none"
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Utility Bill Proof Upload (PNG/PDF) */}
          <div className="space-y-2 rounded-xl border border-zinc-200 p-3.5">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-zinc-800">Utility Bill Proof (Optional)</p>
              <span className="text-[11px] text-zinc-400">PNG, JPG, WebP, or PDF</span>
            </div>

            <input
              ref={sharedFileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,application/pdf"
              onChange={(e) => handleSelectSharedProof(e.target.files?.[0])}
              className="hidden"
            />

            {sharedProofFile ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                <div className="flex items-center gap-2 min-w-0">
                  <Paperclip className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate font-medium">{sharedProofFile.payload.fileName}</span>
                  <span className="shrink-0 text-[11px] text-emerald-700">
                    ({formatBytesHuman(sharedProofFile.sizeBytes)})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSharedProofFile(null)}
                  className="text-emerald-700 hover:text-emerald-900"
                  aria-label="Remove staged proof"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : editingSharedBill?.billProofFileId && !sharedRemoveProof ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs">
                <span className="truncate text-zinc-700">
                  Attached: {editingSharedBill.billProofName || 'Utility bill'}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setViewingProof({
                        fileId: editingSharedBill.billProofFileId!,
                        fileName: editingSharedBill.billProofName,
                        mimeType: editingSharedBill.billProofMimeType,
                      })
                    }
                    className="font-medium text-zinc-900 underline"
                  >
                    View
                  </button>
                  <button
                    type="button"
                    onClick={() => sharedFileRef.current?.click()}
                    className="font-medium text-zinc-700 hover:text-zinc-900"
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    onClick={() => setSharedRemoveProof(true)}
                    className="font-medium text-rose-600 hover:text-rose-700"
                  >
                    Remove
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => sharedFileRef.current?.click()}
                disabled={preparingSharedProof}
                className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-300 bg-zinc-50/70 px-3 text-xs font-medium text-zinc-700 hover:border-zinc-400 hover:bg-zinc-100/70"
              >
                {preparingSharedProof ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4" />
                )}
                <span>
                  {preparingSharedProof
                    ? 'Preparing file...'
                    : 'Attach TNB / Water Bill (PNG or PDF)'}
                </span>
              </button>
            )}
          </div>

          <div className="flex justify-end gap-2 border-t border-zinc-100 pt-3">
            <button
              type="button"
              onClick={() => setSharedModalOpen(false)}
              className="min-h-[42px] rounded-xl border border-zinc-200 px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingShared || preparingSharedProof}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
            >
              {savingShared && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{savingShared ? 'Saving...' : 'Save Bill'}</span>
            </button>
          </div>
        </form>
      </ModalSheet>

      {/* ==================================================================== */}
      {/* MODAL 3: Misc Charge / Credit / Someone Paid First (Reimbursement)  */}
      {/* ==================================================================== */}
      <ModalSheet
        open={miscModalOpen}
        onClose={() => setMiscModalOpen(false)}
        title={editingMiscBill ? `Edit ${editingMiscBill.label}` : 'Add Misc Charge or Credit'}
        subtitle={`For ${activeCycle.label}. Supports equal splits, housemate reimbursements, and individual adjustments.`}
        maxWidthClass="sm:max-w-lg"
      >
        <form onSubmit={handleSaveMiscBill} className="space-y-4">
          {/* 3-Way Segmented Mode Selector */}
          <div className="grid grid-cols-3 rounded-xl border border-zinc-200 bg-zinc-100/80 p-1 text-center">
            {(
              [
                { id: 'equal', label: 'Split Equally' },
                { id: 'reimbursement', label: 'Someone Paid First' },
                { id: 'individual', label: 'Individual' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setMiscMode(opt.id);
                  setMiscError(null);
                }}
                className={`min-h-[38px] rounded-lg px-2 text-xs font-medium transition-colors ${
                  miscMode === opt.id
                    ? 'bg-white text-zinc-900 shadow-xs'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {miscError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{miscError}</span>
            </div>
          )}

          {/* Label & Amount */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="misc-label" className="block text-xs font-medium text-zinc-700">
                Description
              </label>
              <input
                id="misc-label"
                type="text"
                value={miscLabel}
                onChange={(e) => setMiscLabel(e.target.value)}
                placeholder={
                  miscMode === 'reimbursement'
                    ? 'e.g. New TV delivery'
                    : miscMode === 'equal'
                      ? 'e.g. main door+locker'
                      : 'e.g. adjustment or locker key'
                }
                required
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="misc-amount" className="block text-xs font-medium text-zinc-700">
                {miscMode === 'reimbursement'
                  ? 'Total Paid Upfront (RM)'
                  : miscMode === 'equal'
                    ? 'Total Amount to Split (RM)'
                    : 'Amount (RM)'}
              </label>
              <div className="relative mt-1.5">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-zinc-400">
                  RM
                </span>
                <input
                  id="misc-amount"
                  type="text"
                  inputMode="decimal"
                  value={miscAmountRm}
                  onChange={(e) => setMiscAmountRm(e.target.value)}
                  placeholder={miscMode === 'individual' ? '100.00 or -6.60' : '49.50'}
                  required
                  className="min-h-[42px] w-full rounded-xl border border-zinc-200 pl-9 pr-3 text-sm font-medium tabular-money focus:border-zinc-900 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Individual Mode Specific Controls */}
          {miscMode === 'individual' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="misc-tenant" className="block text-xs font-medium text-zinc-700">
                    Housemate
                  </label>
                  <select
                    id="misc-tenant"
                    value={miscTargetTenantId}
                    onChange={(e) => setMiscTargetTenantId(e.target.value)}
                    className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                  >
                    {allTenantsSorted.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                        {t.status === 'moved_out' ? ' (Moved out)' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <p className="block text-xs font-medium text-zinc-700">Direction</p>
                  <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setMiscSign('charge')}
                      className={`min-h-[42px] rounded-xl border text-xs font-medium ${
                        miscSign === 'charge'
                          ? 'border-zinc-900 bg-zinc-900 text-white'
                          : 'border-zinc-200 bg-white text-zinc-700'
                      }`}
                    >
                      + Charge
                    </button>
                    <button
                      type="button"
                      onClick={() => setMiscSign('credit')}
                      className={`min-h-[42px] rounded-xl border text-xs font-medium ${
                        miscSign === 'credit'
                          ? 'border-emerald-700 bg-emerald-700 text-white'
                          : 'border-zinc-200 bg-white text-zinc-700'
                      }`}
                    >
                      - Credit
                    </button>
                  </div>
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-700">
                <input
                  type="checkbox"
                  checked={miscCreditsDeposit}
                  onChange={(e) => setMiscCreditsDeposit(e.target.checked)}
                  className="h-4 w-4 rounded border-zinc-300 accent-zinc-900"
                />
                <span>
                  This line is a refundable deposit (auto-prompt to credit Deposit Counter on
                  confirm)
                </span>
              </label>
            </div>
          )}

          {/* Reimbursement Mode: Who Paid Upfront */}
          {miscMode === 'reimbursement' && (
            <div>
              <label htmlFor="misc-paid-by" className="block text-xs font-medium text-zinc-700">
                Who Paid Upfront?
              </label>
              <select
                id="misc-paid-by"
                value={miscPaidByTenantId}
                onChange={(e) => setMiscPaidByTenantId(e.target.value)}
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
              >
                {activeTenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.isHouseLead ? ' (House Lead)' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Equal & Reimbursement Mode: Split Among Participant Chips */}
          {(miscMode === 'equal' || miscMode === 'reimbursement') && (
            <div>
              <p className="text-xs font-medium text-zinc-700">Split Among</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {activeTenants.map((tenant) => {
                  const selected = miscParticipants.includes(tenant.id);
                  return (
                    <button
                      key={tenant.id}
                      type="button"
                      onClick={() => setMiscParticipants((prev) => toggleChip(prev, tenant.id))}
                      className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${
                        selected
                          ? 'border-zinc-900 bg-zinc-900 text-white'
                          : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
                      }`}
                    >
                      {selected && <Check className="h-3.5 w-3.5" />}
                      <span>{tenant.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Live Net Split / Reimbursement Preview */}
          {miscPreview && (
            <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 text-xs space-y-2">
              <div className="flex items-center justify-between font-semibold text-zinc-900">
                <span>
                  {miscPreview.mode === 'reimbursement'
                    ? 'Live Net Reimbursement Preview'
                    : miscPreview.mode === 'equal'
                      ? 'Live Equal Split Preview'
                      : 'Statement Impact Preview'}
                </span>
                {miscPreview.roundingInfo && (
                  <span className="font-medium text-zinc-600">
                    {miscPreview.roundingInfo.hint}
                  </span>
                )}
              </div>

              <div className="space-y-1.5">
                {Object.entries(miscPreview.shares).map(([tid, shareSen]) => {
                  const t = tenantsById[tid];
                  return (
                    <div
                      key={tid}
                      className="flex items-center justify-between rounded-lg border border-zinc-200/80 bg-white px-3 py-1.5"
                    >
                      <span className="font-medium text-zinc-800">
                        {t?.name ?? 'Tenant'}
                        {t?.isHouseLead && (
                          <span className="ml-1.5 text-[11px] font-normal text-zinc-500">
                            (Self-Settled)
                          </span>
                        )}
                      </span>
                      <span
                        className={`font-semibold tabular-money ${
                          shareSen < 0 ? 'text-emerald-700' : 'text-zinc-900'
                        }`}
                      >
                        <MoneyText sen={shareSen} signed />
                        {shareSen < 0 ? ' credit' : ''}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Optional Proof Attachment for Misc */}
          <div className="flex items-center justify-between rounded-xl border border-zinc-200 px-3.5 py-2.5 text-xs">
            <input
              ref={miscFileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,application/pdf"
              onChange={(e) => handleSelectMiscProof(e.target.files?.[0])}
              className="hidden"
            />
            {miscProofFile ? (
              <div className="flex w-full items-center justify-between gap-2 text-emerald-700">
                <span className="truncate font-medium">
                  Attached: {miscProofFile.payload.fileName} ({formatBytesHuman(miscProofFile.sizeBytes)})
                </span>
                <button type="button" onClick={() => setMiscProofFile(null)}>
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : editingMiscBill?.billProofFileId && !miscRemoveProof ? (
              <div className="flex w-full items-center justify-between gap-2">
                <span className="truncate text-zinc-700">
                  Attached: {editingMiscBill.billProofName || 'Receipt proof'}
                </span>
                <button
                  type="button"
                  onClick={() => setMiscRemoveProof(true)}
                  className="font-medium text-rose-600"
                >
                  Remove
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => miscFileRef.current?.click()}
                disabled={preparingMiscProof}
                className="inline-flex items-center gap-1.5 font-medium text-zinc-600 hover:text-zinc-900"
              >
                {preparingMiscProof ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Paperclip className="h-3.5 w-3.5" />
                )}
                <span>Attach proof receipt (optional)</span>
              </button>
            )}
          </div>

          <div className="flex justify-end gap-2 border-t border-zinc-100 pt-3">
            <button
              type="button"
              onClick={() => setMiscModalOpen(false)}
              className="min-h-[42px] rounded-xl border border-zinc-200 px-4 text-sm font-medium text-zinc-700 hover:bg-zinc-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingMisc || preparingMiscProof}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-zinc-900 px-4 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
            >
              {savingMisc && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{savingMisc ? 'Saving...' : 'Save Misc Item'}</span>
            </button>
          </div>
        </form>
      </ModalSheet>

      <FileViewerModal
        open={Boolean(viewingProof)}
        onClose={() => setViewingProof(null)}
        fileId={viewingProof?.fileId ?? null}
        fileName={viewingProof?.fileName}
        mimeType={viewingProof?.mimeType}
        asAdmin
      />
    </div>
  );
}
