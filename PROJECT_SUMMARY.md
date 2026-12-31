# House Ledger — Project Summary

## Overview & Purpose
**House Ledger** is a minimalistic, mobile-first web app for tracking shared housemate rent, recurring and variable bills, miscellaneous expenses/reimbursements, and security deposits in Malaysian Ringgit (`MYR`). It is **tracking-only** with no payment gateway. Tenants open a personal link on their phone to see what everyone owes and upload payment receipts; the admin reviews OCR hints and manually confirms full or partial payments.

## Live URL & Infrastructure
- **Live App:** https://rent-payment-7bj3rajp3q-as.a.run.app
  - `/` — Public shared house overview (no login wall; everyone sees balances, statuses, and deposits)
  - `/t/:token` — Zero-PIN personal tenant link (mobile-first receipt upload, DuitNow payment sheet, history, deposit)
  - `/admin` — Admin management console (Google Sign-In restricted to allowlist)
- **GitHub:** https://github.com/sayeke/Rent-payment (`main` branch)
- **Hosting (100% Free, No Credit Card):** Google Cloud **Starter Tier** (billing-free sandbox)
  - **GCP Project:** `local-flames-l3x0l` · **Region:** `asia-southeast1` (Singapore)
  - **Cloud Run Service:** `rent-payment` (`--no-build` Node runtime, no `Dockerfile`)
  - **Database:** Firestore Enterprise named database `rent-payment-db` (`--free-tier-limited`)
  - **Auth:** Firebase Auth (Google Sign-In for Admin; allowlisted email: `aryanaares2005@gmail.com`)

## Tech Stack
- **Frontend (`src/`):** React 19, TypeScript, Vite 8, Tailwind CSS v4, `lucide-react`
- **Backend (`server.js`, `server/`):** Node.js 22 ESM, Express 4, `firebase-admin`
- **Realtime Sync:** Firebase Web SDK `onSnapshot` listeners over read-only shared house collections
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
- **House Lead Mode (`isHouseLead`):** Included in shared bill denominators when selected, marked `SELF_SETTLED`, and excluded from outstanding collection totals.
- **Deposits & Move-In/Move-Out:** Per-tenant deposit counter + audit log, configurable Move-In Package (seeded with `TA FEE RM 112.50`, `Deposit RM 1,050.00 [credits deposit counter]`, `Locker key RM 1.50`), selective Month Rollover (carries unpaid leftovers/credits with `CARRYOVER_SETTLED` guard against double-counting), and Move-Out Refund Settlement (`Deposit − Unpaid Balance − Deductions`).
- **DuitNow Payment Sheet:** Displays admin's uploaded DuitNow QR with **Save QR to Photos** + 1-tap copy for payee name, bank, account number, DuitNow ID, and exact amount due.
- **Assist-Only OCR & Manual Confirmation:** Defaults to payee `Muhammad Aryan Aares` and bank `CIMB` (editable aliases & last-4 digits in Settings). Ignores fees (`RM 0.00`) and account balances, checks transaction status, and flags duplicate file hashes / bank Reference IDs. **Never auto-confirms** — receipts always enter `PENDING_REVIEW` (`confirmedAmountSen: 0`). Admin confirms **Full (`RM 0`)**, **Partial (leftover tracked)**, **Reject** (with reason), or **Undo/Reverse** (atomically reverses any linked move-in deposit credit).
- **Explicit Exclusions:** No payment gateway, no WhatsApp text export/copy button, and no PWA install prompt.

## Security & Data Architecture
- **Firestore Rules (`firestore.rules`, audited 5/5):** `allow write: if false` on all collections; every mutation goes through Express + Firebase Admin SDK.
- **Server-Only Private Collections (`allow read, write: if false`):**
  - `admin_config` — Verified Google admin email allowlist
  - `tenant_tokens` — Personal portal tokens & private admin notes
  - `payment_submission_private` — Receipt file IDs/hashes, filenames, tenant notes, structured OCR output (raw text snippets dropped), and `reviewedByEmail`
  - `receipt_files` — Raw binary receipts, utility bill proofs, and DuitNow QR image
  - `settings/payment_instructions` — Full payee name, aliases, account number, DuitNow ID, and QR reference (blocked by `settingId == 'house'`)
- **Public Read-Only House Collections (zero PII):** `settings/house`, `tenants`, `fixed_bills`, `cycles`, `bill_items`, `payment_submissions`, `ledger_transactions`, `deposit_transactions` (uses `'House Admin'` actor label instead of admin emails).
- **Protected File Serving (`GET /api/files/:fileId`):** `payment_receipt` and `duitnow_qr` require header-only Admin `Authorization: Bearer <idToken>` or active tenant `X-Tenant-Token` (no `?token=` query params); `utility_bill` is readable by house viewers.

## Key Repository Paths
- `shared/` — `types.ts`, `money.ts`, `rounding.ts`, `calculator.ts`, unit tests
- `src/ocr/` — `preprocess.ts`, `parser.ts`, `clientOcr.ts`, `compress.ts`, unit tests
- `src/lib/` — `firebase.ts`, `api.ts`, `useHouseData.ts`
- `src/pages/` — `HouseHomeView.tsx` (`/`), `TenantView.tsx` (`/t/:token`), `AdminView.tsx` (`/admin`)
- `src/components/` — `shared/`, `tenant/`, `admin/` UI modules
- `server.js`, `server/` — Express entrypoint, `firebaseAdmin.js`, `domain.js` (pure JS mirror of `shared/`), `storage.js`, `bootstrap.js`, `routes/public.js`, `routes/admin.js`
- `firestore.rules`, `firebase-blueprint.json`, `public/pdf.worker.min.mjs`, `README.md`

## Dev & Git Conventions
- **Commands:** `npm run build` (`tsc --noEmit && vite build`), `npm start` (`node server.js`), `npm test` (`vitest run` — 39 tests passing), `npm run dev:server`, `npm run dev:client`
- **Git Identity:** Repo-local author is strictly `aryan <aryan@users.noreply.github.com>`. Keep commits clean and atomic with no AI names or co-author trailers.
- **No Tech-Stack UI Copy:** Keep user-facing UI labels strictly domain-focused (do not display underlying cloud/framework names).
