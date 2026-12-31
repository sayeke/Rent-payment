# C-20-24 — Project Summary & Runbook

## Overview & Purpose
**C-20-24** is a minimalistic, mobile-first web app for tracking shared housemate rent, recurring and variable bills, miscellaneous expenses/reimbursements, and security deposits in Malaysian Ringgit (`MYR`). It is **tracking-only** with no payment gateway. Everyone shares **one link** — housemates see clean totals first, tap **Details** to expand the itemized breakdown, and click their name to open their page (`/tenant/<name>`) to view DuitNow payment info and upload transfer receipts. The admin reviews OCR hints and manually confirms full or partial payments.

## Live URLs & Infrastructure
- **Current Live App:** https://rent-payment-7bj3rajp3q-as.a.run.app
- **Target Renamed Service:** `c-20-24` (see Deployment Runbook below)
- **Routes:**
  - `/` — Public shared house overview (totals first, expandable `Details (N)`, Deposit Counter with payout credits, Move-In Rates, **How to Pay** DuitNow sheet)
  - `/tenant/:slug` — Housemate page (click any name on `/`; clean slugs like `/tenant/danish`, `/tenant/atie`, with duplicate-name suffix handling and housemate switcher in header). Legacy `/t/:token` and `/tenant/:docId` remain supported as fallbacks.
  - `/admin` — Admin management console (Google Sign-In restricted to allowlist)
- **GitHub:** https://github.com/sayeke/Rent-payment (`main` branch)
- **Hosting:** Google Cloud **Starter Tier** (billing-free managed sandbox)
  - **GCP Project:** `local-flames-l3x0l` · **Project Number:** `776693543479` · **Region:** `asia-southeast1` (Singapore)
  - **Cloud Run Service:** `rent-payment` (target rename: `c-20-24`), `--no-build` on `nodejs22` base image (no `Dockerfile`), `512Mi` memory, `1` CPU, `maxScale: 1`, `--no-cpu-boost`
  - **Database:** Firestore Enterprise named database `rent-payment-db`
  - **Auth:** Firebase Auth (Google Sign-In for Admin; allowlisted email: `aryanaares2005@gmail.com`)
  - **Service Accounts in Project:** `776693543479-compute@developer.gserviceaccount.com` (Cloud Run runtime), `firebase-adminsdk-fbsvc@local-flames-l3x0l.iam.gserviceaccount.com`, `ais-sa@local-flames-l3x0l.iam.gserviceaccount.com`

## Tech Stack
- **Frontend (`src/`):** React 19, TypeScript, Vite 8, Tailwind CSS v4, `lucide-react`
- **Backend (`server.js`, `server/`):** Node.js 22+ ESM, Express 4, `firebase-admin`
- **Realtime Sync:** Firebase Web SDK `onSnapshot` listeners over read-only shared house collections + `GET /api/house/payment-info` sync for DuitNow payout info
- **Brand Assets:** `public/favicon.svg` + `src/components/shared/HouseLogo.tsx` (`#1F6F5C` geometric house + ledger mark), title `C-20-24 · Rent & Bills`
- **Receipt OCR (`src/ocr/`):** 100% client-side (zero server cost, receipts stay on-device during scanning)
  - Digital PDFs: `pdfjs-dist` text-layer extraction (with `y`/`x` row reconstruction + canvas OCR fallback for scanned PDFs)
  - PNG/JPG/WebP screenshots: canvas preprocessing (resize, auto dark-mode inversion, contrast stretch) + singleton `tesseract.js` v7 Web Worker
  - Client-side compression (WebP/JPEG max 1200px, <= 650 KB; PDFs <= 680 KB) stored as Firestore `Bytes` in `receipt_files`

## Core Domain Rules & Features
- **Integer Sen Arithmetic:** All money is stored as integer sen (`RM 572.30` = `57230`) to prevent floating-point drift.
- **Smart Rounding (default):** Keeps `.x0–.x5` as-is (e.g., `.33` stays `.33`) and rounds `.x6–.x9` away from zero to the next 10 sen (e.g., `.38` → `.40`). Also supports `exact`, `round_up_10`, and manual per-tenant overrides.
- **4 Bill Types:**
  1. **Rent (`rent`):** Fixed custom monthly amount per tenant.
  2. **Fixed Shared (`fixed_shared`):** Recurring templates (e.g., WiFi) split among toggled participants.
  3. **Variable Shared (`variable_shared`):** Monthly bills (e.g., Electric/Water) with optional PNG/PDF **Utility Bill Proof** attachment.
  4. **Misc (`misc`):** Supports `equal` split, `individual` (`+` charge / `-` credit), and `reimbursement` (when a housemate pays upfront, e.g., new TV delivery — credits payer automatically).
- **Admin / Self-Settled Role (`isHouseLead`):** User-facing UI labels this role **`Admin`** (and **`Admin · Self-Settled`**) — never "House Lead". Included in shared bill denominators when selected, marked `SELF_SETTLED`, and excluded from outstanding collection totals.
- **First Month & Month Deletion:** Fresh ledgers start at **January 2027 (`2027-01`)** instead of December 2026 (`getInitialCycleMeta` in `server/bootstrap.js` and `suggestNextCycle` in `src/components/admin/adminUtils.ts`). Admin can delete any month via **Delete Month** (`DELETE /api/admin/cycles/:cycleId`, optional `?removeCarryOvers=true`), which removes the cycle, bills, ledger entries, submissions, and orphaned files without touching deposits.
- **Deposit Pool & Buy-In Redistribution:**
  - `computeDepositRedistribution(depositAmountSen, recipientIds)` splits a new tenant's deposit equally using exact integer division (first `rem` recipients get `+1` sen so shares always sum to the exact deposit total).
  - Example: 3 holders at `RM 1,400` each + new tenant pays `RM 1,050` → new tenant holds `RM 1,050`, each original holder drops to `RM 1,050` and gets **`Gets +RM 350.00 (RM 1,050 ÷ 3 from <Name>)`**, pool stays `RM 4,200`.
  - Supported inside `POST /api/admin/submissions/:id/confirm`, `POST /api/admin/payments/manual`, and standalone **`POST /api/admin/deposits/buy-in`** (Deposits tab **Split New Tenant Deposit** modal), with optional bill credit line items (`sourceSubmissionId`).
  - `POST /api/admin/submissions/:id/reverse` atomically reverses linked deposit adjustments across **both** the payer and every recipient and removes any linked `sourceSubmissionId` bill credits.
  - All `tx.get(...)` calls in Firestore transactions MUST run before any `tx.set(...)` / `tx.update(...)`.
- **DuitNow Payment Sheet:** Opened directly from **How to Pay** on `/` and inside `/tenant/:slug`. Displays admin's uploaded DuitNow QR with **Save QR to Photos** + 1-tap copy for payee name, bank, account number, DuitNow ID, and exact amount due.
- **Assist-Only OCR & Manual Confirmation:** Defaults to payee `Muhammad Aryan Aares` and bank `CIMB` (editable aliases & last-4 digits in Settings). Ignores fees (`RM 0.00`) and account balances, checks transaction status, and flags duplicate file hashes / bank Reference IDs. **Never auto-confirms** — receipts always enter `PENDING_REVIEW` (`confirmedAmountSen: 0`). Admin confirms **Full (`RM 0`)**, **Partial**, **Reject** (with reason), or **Undo/Reverse**.
- **Explicit Exclusions:** No payment gateway, no WhatsApp text export/copy button, no personal-link sharing workflow, and no PWA install prompt.

## Security & Data Architecture
- **Firestore Rules (`firestore.rules`):** `allow write: if false` on all collections; every mutation goes through Express + Firebase Admin SDK.
- **Server-Only Private Collections (`allow read, write: if false`):**
  - `admin_config` — Verified Google admin email allowlist
  - `tenant_tokens` — Legacy tokens & private admin notes
  - `payment_submission_private` — Receipt file IDs/hashes, filenames, tenant notes, structured OCR output (raw text snippets dropped), and `reviewedByEmail`
  - `receipt_files` — Raw binary receipts, utility bill proofs, and DuitNow QR image
  - `settings/payment_instructions` — Full payee name, aliases, account number, DuitNow ID, and QR reference (blocked by `settingId == 'house'`)
- **Public Read-Only House Collections (zero PII):** `settings/house`, `tenants`, `fixed_bills`, `cycles`, `bill_items`, `payment_submissions`, `ledger_transactions`, `deposit_transactions` (uses `'House Admin'` actor label instead of admin emails).
- **Single-Link House APIs (`server/routes/public.js`):**
  - `GET /api/health` — Returns `{ ok: true, databaseId, timestamp }`
  - `GET /api/house/overview` & `GET /api/house/payment-info` — Return merged house settings so **How to Pay** works directly on `/`
  - `GET /api/tenants/:tenantId/portal` & `POST /api/tenants/:tenantId/submissions` — Resolve by Firestore doc ID **or** readable name slug (e.g. `danish`)
  - `GET /api/files/:fileId` — Streams `utility_bill`, `duitnow_qr`, and `payment_receipt` for the shared house link (`X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=300`)
  - Legacy `/api/tenant/:token/portal` and `/api/tenant/:token/submissions` remain as fallbacks.
- **Admin Routes (`/api/admin/*`):** Strictly protected by Firebase Auth Google ID token verification (`email_verified === true`) + `admin_config/access` allowlist.

## Cloud Run Deployment Runbook

> **CRITICAL — Starter Tier End-User Restriction:**
> `local-flames-l3x0l` is currently on Google Cloud **Starter Tier** (`organizations/71994629047/roles/runSaasUserFreeTier`). Direct Cloud Run deploys from a local PC using personal `gcloud auth login` credentials fail with:
> `PERMISSION_DENIED: Deployments using end-user credentials are not allowed for this account.`
>
> **Choose one of the two sanctioned deploy paths:**
> 1. **Managed VM / Platform (stays 100% billing-free):** Pull `main` from GitHub inside the original VM/platform that provisioned `local-flames-l3x0l` and run the deploy command below.
> 2. **From any local PC / Cloud Shell (after enabling billing):** Link a billing account at https://console.cloud.google.com/billing/linkedaccount?project=local-flames-l3x0l, then run the deploy command below with `gcloud auth login` as `aryanaares2005@gmail.com`.

### Prerequisites
- `gcloud beta` component is **required** for `--no-build` deploys:
  - Standard: `gcloud components install beta --quiet`
  - Windows non-interactive fix (when bundled Python refuses self-update):
    ```powershell
    $tmpPy = (& gcloud components copy-bundled-python | Select-Object -Last 1).Trim()
    $env:CLOUDSDK_PYTHON = $tmpPy
    gcloud components install beta --quiet
    ```
- `.gcloudignore` excludes dev/browser-only packages (`node_modules/@napi-rs/`, `tesseract.js`, `pdfjs-dist`, `firebase/`, `vite`, `vitest`, `typescript`, etc.) while keeping `dist/` and pure-JS runtime deps (`express`, `firebase-admin`), so the `--no-build` upload stays below the 250 MiB limit and avoids shipping Windows `.node` binaries to Linux.

### Build & Deploy Commands
```bash
git clone https://github.com/sayeke/Rent-payment.git
cd Rent-payment
# (On subsequent updates: git pull)
npm install
npm test
npm run build

# Option 1: Update existing service (keeps rent-payment-7bj3rajp3q-as.a.run.app)
gcloud beta run deploy rent-payment \
  --source=. \
  --region=asia-southeast1 \
  --project=local-flames-l3x0l \
  --allow-unauthenticated \
  --no-build \
  --base-image=nodejs22 \
  --max-instances=1 \
  --memory=512Mi \
  --cpu=1 \
  --no-cpu-boost \
  --quiet

# Option 2: Deploy under the renamed C-20-24 service URL (c-20-24-*.a.run.app)
gcloud beta run deploy c-20-24 \
  --source=. \
  --region=asia-southeast1 \
  --project=local-flames-l3x0l \
  --allow-unauthenticated \
  --no-build \
  --base-image=nodejs22 \
  --max-instances=1 \
  --memory=512Mi \
  --cpu=1 \
  --no-cpu-boost \
  --quiet
```

### Post-Deploy Checklist
1. **If deploying a new service name (`c-20-24`), authorize its domain for Google Sign-In:**
   - **Console:** https://console.firebase.google.com/project/local-flames-l3x0l/authentication/settings → **Authorized domains** → add `<service>-<hash>-as.a.run.app`.
   - **API:** `GET` / `PATCH` `https://identitytoolkit.googleapis.com/admin/v2/projects/local-flames-l3x0l/config?updateMask=authorizedDomains` with `Authorization: Bearer $(gcloud auth print-access-token)` and `x-goog-user-project: local-flames-l3x0l`.
2. **Release Firestore rules (only when `firestore.rules` changes):**
   ```bash
   gcloud alpha firebase security-rules release "cloud.firestore/rent-payment-db" \
     --source=firestore.rules \
     --project=local-flames-l3x0l \
     --quiet
   ```
3. **Smoke checks:**
   - `GET <url>/api/health` → `{ "ok": true, "databaseId": "rent-payment-db" }`
   - `GET <url>/api/house/overview` → HTTP `200` with `house.houseName === "C-20-24"` (triggers `ensureBootstrapped()` to migrate Firestore `settings/house.houseName` if still `"House Ledger"`)
   - `GET <url>/` → HTTP `200` with `<title>C-20-24 · Rent &amp; Bills</title>`
4. **Live data cleanup:** Sign in at `<url>/admin`, select **December 2026** (if present), and click **Delete Month** so **January 2027** is the first month.
5. **Cleanup old service (optional):** Once `c-20-24` is verified working end-to-end, delete `rent-payment` if no longer needed (`gcloud run services delete rent-payment --region=asia-southeast1 --project=local-flames-l3x0l`).

## Key Repository Paths
- `shared/` — `types.ts`, `money.ts`, `rounding.ts`, `calculator.ts`, unit tests
- `src/ocr/` — `preprocess.ts`, `parser.ts`, `clientOcr.ts`, `compress.ts`, unit tests
- `src/lib/` — `firebase.ts`, `api.ts`, `useHouseData.ts`
- `src/pages/` — `HouseHomeView.tsx` (`/`), `TenantView.tsx` (`/tenant/:slug`, `/t/:token`), `AdminView.tsx` (`/admin`)
- `src/components/` — `shared/` (`HouseLogo.tsx`, `tenantSlug.ts`, `tenantAvatar.ts`, `ModalSheet.tsx`, `StatusPill.tsx`, `MoneyText.tsx`, `FileViewerModal.tsx`), `tenant/`, `admin/`
- `server.js`, `server/` — Express entrypoint, `firebaseAdmin.js`, `domain.js` (pure JS mirror of `shared/`), `storage.js`, `bootstrap.js`, `routes/public.js`, `routes/admin.js`
- `firestore.rules`, `firebase-blueprint.json`, `public/favicon.svg`, `public/pdf.worker.min.mjs`, `README.md`

## Dev, Parity & Git Conventions
- **Commands:** `npm install`, `npm test` (`vitest run` — **41 tests passing**), `npm run build` (`tsc --noEmit && vite build`), `npm start` (`node server.js`), `npm run dev:server`, `npm run dev:client`
- **Local UI preview without GCP ADC:** `npx vite preview --port 8081` connects directly to public Firestore live reads without crashing on missing Application Default Credentials. (`node server.js` requires GCP ADC locally for `/api/house/payment-info` and write endpoints; port `8080` may be used by Docker, so pass `PORT=8081` if needed.)
- **Domain Parity Rule:** Whenever modifying `shared/calculator.ts`, `shared/money.ts`, or `shared/rounding.ts`, mirror the exact same change in `server/domain.js` and add parity tests in both `shared/__tests__/calculator.test.ts` and `server/__tests__/domain.test.ts`.
- **Package Lockfile:** Repo tracks `bun.lock` only (do not commit `package-lock.json`).
- **Git Identity:** Repo-local author is strictly `aryan <aryan@users.noreply.github.com>`. Keep commits clean and atomic with no AI names or co-author trailers.
- **No Tech-Stack UI Copy:** Keep user-facing UI labels strictly domain-focused (do not display underlying cloud/framework names).
