import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  KeyRound,
  Loader2,
  RefreshCw,
  Send,
  Smartphone,
  Trash2,
} from 'lucide-react';
import type { AdminPushConfig, QuickUploadConfig } from '../../../shared/types';
import {
  deleteAdminPushSubscription,
  fetchAdminPushConfig,
  fetchQuickUploadConfig,
  registerAdminPushSubscription,
  rotateQuickUploadKey,
  sendAdminTestPush,
  updateAdminPushEnabled,
  updateQuickUploadEnabled,
} from '../../lib/api';
import {
  buildDefaultDeviceLabel,
  detectPushEnvironment,
  getExistingPushSubscription,
  subscribeCurrentDevice,
  unsubscribeCurrentDevice,
  type PushEnvironment,
} from '../../lib/webPush';
import { extractErrorMessage, formatDateTime } from './adminUtils';

export function AdminIntegrationsCards() {
  // Push notifications state
  const [pushEnv, setPushEnv] = useState<PushEnvironment>(() => detectPushEnvironment());
  const [pushConfig, setPushConfig] = useState<AdminPushConfig | null>(null);
  const [loadingPush, setLoadingPush] = useState(true);
  const [localSubEndpoint, setLocalSubEndpoint] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState<string | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  const [pushToast, setPushToast] = useState<string | null>(null);

  // WhatsApp Quick Upload state
  const [quickConfig, setQuickConfig] = useState<QuickUploadConfig | null>(null);
  const [loadingQuick, setLoadingQuick] = useState(true);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [quickBusy, setQuickBusy] = useState<string | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [quickToast, setQuickToast] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [showShortcutGuide, setShowShortcutGuide] = useState(false);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const tenantsUrl = `${origin}/api/quick-upload/tenants?format=lines`;
  const uploadUrl = `${origin}/api/quick-upload`;

  const loadConfigs = useCallback(async () => {
    setPushEnv(detectPushEnvironment());
    setLoadingPush(true);
    setLoadingQuick(true);

    try {
      const [pushRes, existingSub] = await Promise.all([
        fetchAdminPushConfig(),
        getExistingPushSubscription().catch(() => null),
      ]);
      setPushConfig(pushRes);
      setLocalSubEndpoint(existingSub?.endpoint ?? null);
    } catch (err) {
      setPushError(extractErrorMessage(err, 'Failed to load notification settings.'));
    } finally {
      setLoadingPush(false);
    }

    try {
      const quickRes = await fetchQuickUploadConfig();
      setQuickConfig(quickRes);
    } catch (err) {
      setQuickError(extractErrorMessage(err, 'Failed to load quick-upload settings.'));
    } finally {
      setLoadingQuick(false);
    }
  }, []);

  useEffect(() => {
    void loadConfigs();
  }, [loadConfigs]);

  const copyValue = async (field: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => {
        setCopiedField((prev) => (prev === field ? null : prev));
      }, 2000);
    } catch {
      setQuickError('Could not copy automatically. Select and copy the text manually.');
    }
  };

  const handleEnableDevice = async () => {
    if (!pushConfig?.vapidPublicKey) return;
    setPushError(null);
    setPushToast(null);
    setPushBusy('enable');
    try {
      const sub = await subscribeCurrentDevice(pushConfig.vapidPublicKey);
      const updated = await registerAdminPushSubscription({
        subscription: sub.toJSON(),
        label: buildDefaultDeviceLabel(),
      });
      setPushConfig(updated);
      setLocalSubEndpoint(sub.endpoint);
      setPushEnv(detectPushEnvironment());
      setPushToast('Notifications enabled on this device.');
    } catch (err) {
      setPushEnv(detectPushEnvironment());
      setPushError(extractErrorMessage(err, 'Could not enable notifications on this device.'));
    } finally {
      setPushBusy(null);
    }
  };

  const handleDisableThisDevice = async () => {
    setPushError(null);
    setPushToast(null);
    setPushBusy('disable_local');
    try {
      const endpoint = await unsubscribeCurrentDevice();
      if (endpoint) {
        const updated = await deleteAdminPushSubscription(endpoint);
        setPushConfig(updated);
      }
      setLocalSubEndpoint(null);
      setPushToast('Notifications disabled on this device.');
    } catch (err) {
      setPushError(extractErrorMessage(err, 'Could not disable notifications.'));
    } finally {
      setPushBusy(null);
    }
  };

  const handleRemoveDevice = async (deviceId: string) => {
    setPushError(null);
    setPushToast(null);
    setPushBusy(`remove:${deviceId}`);
    try {
      const updated = await deleteAdminPushSubscription(deviceId);
      setPushConfig(updated);
      setPushToast('Device removed.');
    } catch (err) {
      setPushError(extractErrorMessage(err, 'Could not remove device.'));
    } finally {
      setPushBusy(null);
    }
  };

  const handleToggleGlobalPush = async () => {
    if (!pushConfig) return;
    setPushError(null);
    setPushToast(null);
    setPushBusy('toggle');
    try {
      const updated = await updateAdminPushEnabled(!pushConfig.enabled);
      setPushConfig(updated);
      setPushToast(updated.enabled ? 'Receipt alerts resumed.' : 'Receipt alerts paused.');
    } catch (err) {
      setPushError(extractErrorMessage(err, 'Failed to update alert status.'));
    } finally {
      setPushBusy(null);
    }
  };

  const handleSendTest = async () => {
    setPushError(null);
    setPushToast(null);
    setPushBusy('test');
    try {
      const result = await sendAdminTestPush();
      if (result.sent > 0) {
        setPushToast(
          `Test notification sent to ${result.sent} device${result.sent === 1 ? '' : 's'}.`,
        );
      } else if (result.errors.length > 0) {
        setPushError(result.errors.join(' · '));
      } else {
        setPushError('No active devices received the test notification.');
      }
      const refreshed = await fetchAdminPushConfig();
      setPushConfig(refreshed);
    } catch (err) {
      setPushError(extractErrorMessage(err, 'Failed to send test notification.'));
    } finally {
      setPushBusy(null);
    }
  };

  const handleRotateKey = async () => {
    if (
      quickConfig?.hasKey &&
      !window.confirm(
        'Generate a new key? Your existing iPhone Shortcut will stop working until you paste the new key into it.',
      )
    ) {
      return;
    }
    setQuickError(null);
    setQuickToast(null);
    setQuickBusy('rotate');
    try {
      const res = await rotateQuickUploadKey();
      setNewKey(res.key);
      setQuickConfig(res.config);
      setShowShortcutGuide(true);
      setQuickToast('New Quick Upload key generated. Copy it below now.');
    } catch (err) {
      setQuickError(extractErrorMessage(err, 'Failed to generate key.'));
    } finally {
      setQuickBusy(null);
    }
  };

  const handleToggleQuickUpload = async () => {
    if (!quickConfig) return;
    setQuickError(null);
    setQuickToast(null);
    setQuickBusy('toggle');
    try {
      const updated = await updateQuickUploadEnabled(!quickConfig.enabled);
      setQuickConfig(updated);
      setQuickToast(updated.enabled ? 'WhatsApp Quick Upload enabled.' : 'WhatsApp Quick Upload disabled.');
    } catch (err) {
      setQuickError(extractErrorMessage(err, 'Failed to update quick-upload status.'));
    } finally {
      setQuickBusy(null);
    }
  };

  const needsIosHomeScreen = pushEnv.isIos && !pushEnv.isStandalone;
  const deviceStatusLabel = localSubEndpoint
    ? 'Enabled on this device'
    : needsIosHomeScreen
      ? 'Add to Home Screen required'
      : pushEnv.permission === 'denied'
        ? 'Blocked in browser settings'
        : !pushEnv.isSupported
          ? 'Not supported here'
          : 'Not enabled';

  const deviceStatusTone = localSubEndpoint
    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : needsIosHomeScreen || pushEnv.permission === 'denied'
      ? 'bg-amber-50 text-amber-800 border-amber-200'
      : 'bg-zinc-100 text-zinc-600 border-zinc-200';

  return (
    <div className="space-y-6">
      {/* ================================================================= */}
      {/* Receipt Push Notifications (Admin-Only, Opt-In)                   */}
      {/* ================================================================= */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-zinc-700" />
              <h3 className="text-sm font-semibold text-zinc-900">Receipt Notifications</h3>
            </div>
            <p className="mt-0.5 text-xs text-zinc-500">
              Get a free push alert on your phone whenever someone uploads a payment receipt.
              Only shown here in Admin Settings — housemates never see notification prompts.
            </p>
          </div>
          <span
            className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-medium ${deviceStatusTone}`}
          >
            {deviceStatusLabel}
          </span>
        </div>

        {pushToast && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{pushToast}</span>
          </div>
        )}

        {pushError && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
          >
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{pushError}</span>
          </div>
        )}

        {needsIosHomeScreen && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
            <div className="flex items-center gap-1.5 font-semibold">
              <Smartphone className="h-4 w-4 shrink-0" />
              <span>iPhone setup (one-time step)</span>
            </div>
            <ol className="mt-2 list-decimal space-y-1 pl-4 text-amber-800">
              <li>Open this site in <strong>Safari</strong>.</li>
              <li>Tap the <strong>Share</strong> icon (square with arrow) at the bottom.</li>
              <li>Choose <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</li>
              <li>Open <strong>C-20-24</strong> from your Home Screen, come back here, and tap <strong>Enable on this device</strong>.</li>
            </ol>
          </div>
        )}

        {loadingPush ? (
          <div className="flex items-center gap-2 py-2 text-xs text-zinc-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading notification settings...</span>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {localSubEndpoint ? (
                <button
                  type="button"
                  onClick={handleDisableThisDevice}
                  disabled={pushBusy !== null}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
                >
                  {pushBusy === 'disable_local' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <BellOff className="h-3.5 w-3.5" />
                  )}
                  <span>Disable on this device</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleEnableDevice}
                  disabled={pushBusy !== null || !pushEnv.isSupported || needsIosHomeScreen}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-zinc-900 px-3.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {pushBusy === 'enable' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Bell className="h-3.5 w-3.5" />
                  )}
                  <span>Enable on this device</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleSendTest}
                disabled={pushBusy !== null || (pushConfig?.devices.length ?? 0) === 0}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {pushBusy === 'test' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                <span>Send Test Notification</span>
              </button>

              {pushConfig && (
                <button
                  type="button"
                  onClick={handleToggleGlobalPush}
                  disabled={pushBusy !== null}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
                >
                  {pushConfig.enabled ? 'Pause all alerts' : 'Resume all alerts'}
                </button>
              )}
            </div>

            {pushConfig && pushConfig.devices.length > 0 && (
              <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 divide-y divide-zinc-200/70">
                <div className="px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
                  Registered devices ({pushConfig.devices.length})
                </div>
                {pushConfig.devices.map((device) => (
                  <div
                    key={device.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-zinc-800 truncate">{device.label}</p>
                      <p className="text-[11px] text-zinc-500">
                        Added {formatDateTime(device.createdAt)}
                        {device.lastNotifiedAt
                          ? ` · Last alert ${formatDateTime(device.lastNotifiedAt)}`
                          : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveDevice(device.id)}
                      disabled={pushBusy !== null}
                      aria-label={`Remove ${device.label}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                    >
                      {pushBusy === `remove:${device.id}` ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Trash2 className="h-3 w-3" />
                      )}
                      <span>Remove</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </section>

      {/* ================================================================= */}
      {/* WhatsApp Quick Upload (iPhone Shortcut)                           */}
      {/* ================================================================= */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-zinc-700" />
              <h3 className="text-sm font-semibold text-zinc-900">
                WhatsApp Quick Upload (iPhone Shortcut)
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-zinc-500">
              Share a receipt straight from WhatsApp to C-20-24 in 2 taps. Uploaded receipts land
              as pending review and scan automatically when you open them in Receipts.
            </p>
          </div>
          <span
            className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-medium ${
              quickConfig?.enabled && quickConfig?.hasKey
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : 'border-zinc-200 bg-zinc-100 text-zinc-600'
            }`}
          >
            {quickConfig?.enabled && quickConfig?.hasKey
              ? 'Active'
              : quickConfig?.hasKey
                ? 'Disabled'
                : 'Not set up'}
          </span>
        </div>

        {quickToast && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{quickToast}</span>
          </div>
        )}

        {quickError && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
          >
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{quickError}</span>
          </div>
        )}

        {loadingQuick ? (
          <div className="flex items-center gap-2 py-2 text-xs text-zinc-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading quick-upload settings...</span>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleRotateKey}
                disabled={quickBusy !== null}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-zinc-900 px-3.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
              >
                {quickBusy === 'rotate' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>{quickConfig?.hasKey ? 'Rotate Key' : 'Generate Key'}</span>
              </button>

              {quickConfig?.hasKey && (
                <button
                  type="button"
                  onClick={handleToggleQuickUpload}
                  disabled={quickBusy !== null}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
                >
                  {quickConfig.enabled ? 'Disable shortcut' : 'Enable shortcut'}
                </button>
              )}

              {quickConfig?.keyPrefix && (
                <span className="text-[11px] text-zinc-500">
                  Key prefix: <code className="font-mono text-zinc-700">{quickConfig.keyPrefix}…</code>
                  {quickConfig.lastUsedAt ? ` · Last used ${formatDateTime(quickConfig.lastUsedAt)}` : ''}
                </span>
              )}
            </div>

            {newKey && (
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3.5 space-y-2">
                <p className="text-xs font-semibold text-emerald-900">
                  Copy this Quick Upload Key now — it is shown once for security.
                </p>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 overflow-x-auto rounded-lg border border-emerald-200 bg-white px-2.5 py-2 font-mono text-xs text-zinc-900">
                    {newKey}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyValue('key', newKey)}
                    className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg bg-emerald-700 px-3 text-xs font-medium text-white hover:bg-emerald-800"
                  >
                    {copiedField === 'key' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copiedField === 'key' ? 'Copied' : 'Copy Key'}</span>
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3 space-y-1.5">
                <p className="text-[11px] font-medium text-zinc-600">Housemates URL (GET)</p>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-lg border border-zinc-200 bg-white px-2 py-1.5 font-mono text-[11px] text-zinc-800">
                    {tenantsUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyValue('tenantsUrl', tenantsUrl)}
                    className="inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50"
                  >
                    {copiedField === 'tenantsUrl' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    <span>{copiedField === 'tenantsUrl' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3 space-y-1.5">
                <p className="text-[11px] font-medium text-zinc-600">Upload URL (POST)</p>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-lg border border-zinc-200 bg-white px-2 py-1.5 font-mono text-[11px] text-zinc-800">
                    {uploadUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyValue('uploadUrl', uploadUrl)}
                    className="inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50"
                  >
                    {copiedField === 'uploadUrl' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    <span>{copiedField === 'uploadUrl' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-zinc-200">
              <button
                type="button"
                onClick={() => setShowShortcutGuide((v) => !v)}
                className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-medium text-zinc-800 hover:bg-zinc-50 rounded-xl"
              >
                <span>iPhone Shortcut Setup Steps</span>
                {showShortcutGuide ? (
                  <ChevronUp className="h-4 w-4 text-zinc-400" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-zinc-400" />
                )}
              </button>
              {showShortcutGuide && (
                <ol className="list-decimal space-y-1.5 border-t border-zinc-100 px-8 py-3 text-xs text-zinc-600">
                  <li>Open the <strong>Shortcuts</strong> app on your iPhone, tap <strong>+</strong>, and name it <strong>Upload to C-20-24</strong>.</li>
                  <li>Tap the <strong>(i)</strong> info icon at the bottom → turn on <strong>Show in Share Sheet</strong> → tap <strong>Anything</strong> and select only <strong>Images</strong> and <strong>PDFs</strong>.</li>
                  <li>Add <strong>Get Contents of URL</strong> (GET) pointing to the <strong>Housemates URL</strong> above with header <code>X-Upload-Key</code> = your key.</li>
                  <li>Add <strong>Split Text</strong> by <strong>New Lines</strong>, then <strong>Choose from List</strong> with prompt <code>Who paid?</code>.</li>
                  <li>Add an <strong>If</strong> check: if <em>File Extension</em> of <strong>Shortcut Input</strong> is <code>pdf</code>, keep Shortcut Input as-is; otherwise add <strong>Resize Image</strong> (Width <code>1600</code>) → <strong>Convert Image</strong> to <strong>JPEG</strong> (Quality ~70%).</li>
                  <li>Add <strong>Get Contents of URL</strong> (POST) pointing to the <strong>Upload URL</strong> above, headers <code>X-Upload-Key</code> = your key and <code>X-Tenant-Name</code> = <em>Chosen Item</em>, and <strong>Request Body = File</strong> set to the PDF / converted JPEG.</li>
                  <li>Add <strong>Get Dictionary Value</strong> for key <code>message</code>, then <strong>Show Notification</strong> with that value.</li>
                </ol>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
