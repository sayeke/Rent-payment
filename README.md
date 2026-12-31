# House Ledger

A shared MYR rent and utility ledger for Malaysian housemates. Built for a single house admin to track monthly rent, shared bills, upfront housemate reimbursements, security deposits, and payment receipts, while giving every housemate transparent visibility into the house balance via zero-PIN personal links.

All monetary calculations use exact integer **sen** (1 MYR = 100 sen) to avoid floating-point drift.

## Features

- **Monthly Rent & Billing Cycles (`YYYY-MM`)**: Manage open/closed monthly cycles (Malaysia time, `Asia/Kuala_Lumpur`), set due dates, and roll over unpaid balances or overpayments automatically into the next month.
- **Fixed Shared Bills**: Define recurring shared templates (e.g., WiFi) with customizable participant lists and per-tenant overrides that carry into new cycles automatically.
- **Variable Monthly Bills & Bill Proof**: Log variable utilities (TNB, Syabas, Indah Water, etc.) with optional image/PDF bill proof attachments that housemates can inspect directly in-app.
- **Misc Charges, Credits & Housemate Reimbursements**: Add individual charges/credits or record shared upfront purchases paid by a housemate so the payer is automatically credited while participants share the cost.
- **Smart Rounding**: Supports `smart` rounding (clean sen splits that preserve the exact bill total), `exact` sen splits, `round_up_10`, and manual per-tenant amount overrides.
- **Security Deposit Counter**: Append-only deposit ledger per tenant tracking move-in deposits, top-ups, deductions, refunds, and adjustments.
- **Move-In Packages & Move-Out Settlement**: Apply configurable move-in fee templates (e.g., TA fee, deposit, locker key) when onboarding a tenant, and run structured move-out settlements with deposit deductions/refunds and automatic token deactivation.
- **Zero-PIN Personal Tenant Links (`/t/:token`)**: Housemates open their personal link on mobile without registering an account or remembering a PIN. They can view their current amount due, itemized breakdown, payment history, deposit vault, and house-wide payment status, and submit transfer receipts.
- **DuitNow QR & Bank Transfer Sheet**: Authenticated tenant portals display the house admin's DuitNow QR code (when uploaded), bank account details, and one-tap copy helpers.
- **Client-Side Receipt OCR Assist**: Uploaded PNG, JPEG, WebP, or PDF bank transfer receipts are compressed and scanned locally in the browser using `tesseract.js` and `pdfjs-dist` to extract the RM amount, payee match, transaction status, reference, and SHA-256 duplicate flag. **OCR is strictly assist-only**—every submission enters `PENDING_REVIEW` (`confirmedAmountSen: 0`) and requires explicit manual confirmation (full, partial, reject, or reverse) by the admin before updating the ledger.

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide Icons, Firebase Web SDK (Google Sign-In + Firestore realtime sync), Tesseract.js, PDF.js
- **Backend**: Node.js (ESM), Express 4, Firebase Admin SDK (`firebase-admin`)
- **Database**: Cloud Firestore Enterprise (named database `rent-payment-db`)
- **Tests**: Vitest

## Project Structure

```text
.
├── index.html                  # Vite SPA entry HTML
├── server.js                   # Express server + static SPA hosting from dist/
├── shared/
│   ├── types.ts                # Shared domain types (cycles, bills, submissions, deposits)
│   ├── money.ts                # MYR / sen formatting and parsing helpers
│   ├── rounding.ts             # Smart, exact, and round-up-10 split algorithms
│   ├── calculator.ts           # Deterministic per-cycle & house ledger calculation engine
│   └── __tests__/              # Unit tests for money, rounding, and ledger calculations
├── server/
│   ├── firebaseAdmin.js        # Firebase Admin init, ID token verification, token lookup, DTO projections
│   ├── bootstrap.js            # Idempotent house settings, payment instructions, and initial cycle setup
│   ├── domain.js               # Server-side ledger mutations, rollovers, and move-out math
│   ├── storage.js              # Binary file validation, SHA-256 hashing, and Firestore blob storage (<= 700 KiB)
│   ├── routes/
│   │   ├── public.js           # /api/health, /api/house/overview, /api/tenant/:token/*, /api/files/:fileId
│   │   └── admin.js            # Authenticated /api/admin/* endpoints for settings, tenants, bills, reviews, deposits
│   └── __tests__/              # Server domain unit tests
├── src/
│   ├── App.tsx                 # Client router (/, /t/:token, /admin)
│   ├── lib/
│   │   ├── firebase.ts         # Firebase Web SDK setup (Auth + named Firestore DB)
│   │   ├── api.ts              # Typed REST client for public, tenant, and admin APIs
│   │   └── useHouseData.ts     # Realtime Firestore listener + REST hydration hook
│   ├── ocr/
│   │   ├── compress.ts         # Client-side image compression and PDF page rendering
│   │   ├── preprocess.ts       # Canvas grayscale/contrast preprocessing for OCR
│   │   ├── parser.ts           # Malaysian bank & DuitNow receipt parser
│   │   ├── clientOcr.ts        # Browser OCR orchestrator + SHA-256 hashing
│   │   └── __tests__/          # Receipt parser unit tests
│   ├── pages/
│   │   ├── HouseHomeView.tsx   # Public house ledger overview (/)
│   │   ├── TenantView.tsx      # Mobile-first personal tenant portal (/t/:token)
│   │   └── AdminView.tsx       # Admin dashboard (/admin)
│   └── components/
│       ├── admin/              # Overview, Bills, Receipts, Tenants, Deposits, Settings, Modals
│       ├── tenant/             # Hero card, Breakdown, DuitNow sheet, Upload sheet, History, Deposit
│       └── shared/             # MoneyText, StatusPill, ModalSheet, FileViewerModal
├── public/
│   └── pdf.worker.min.mjs      # Bundled PDF.js worker served statically
├── firestore.rules             # Firestore security rules (read-only public ledger, server-only writes/PII)
├── firebase-blueprint.json     # Firestore collection schema reference
└── firebase-applet-config.json # Firebase Web App + named Firestore database configuration
```

## Scripts

```bash
# Install dependencies
npm install

# Run frontend and backend in development (two terminals)
npm run dev:server
npm run dev:client

# Type-check and build production frontend into dist/
npm run build

# Start production Express server (serves API + built dist/ SPA on PORT, default 8080)
npm start

# Run test suite (calculator, domain logic, receipt parser)
npm test

# Re-sync PDF.js worker into public/ after upgrading pdfjs-dist
npm run prepare:pdf-worker
```

## Security & Privacy Model

- **Server-Owned Writes**: Every database mutation goes through Express (`firebase-admin`). `firestore.rules` denies all client SDK `create`, `update`, and `delete` operations across every collection.
- **Public Ledger vs. Private Data Split**:
  - Public house ledger collections (`settings/house`, `tenants`, `fixed_bills`, `cycles`, `bill_items`, `payment_submissions`, `ledger_transactions`, `deposit_transactions`) contain zero personal emails, zero tokens, zero full bank account numbers, and zero raw OCR dumps. Public audit trails record `'House Admin'` as the actor label.
  - Sensitive data is isolated in server-only collections (`admin_config`, `tenant_tokens`, `payment_submission_private`, `receipt_files`, and `settings/payment_instructions`) which return `allow read, write: if false` to the client Firestore SDK.
- **Admin Authentication**: All `/api/admin/*` routes verify a Firebase Auth Google Sign-In ID token via `adminAuth.verifyIdToken`, require `email_verified === true`, and check the email against `admin_config/access`.
- **Tenant Access & File Streaming**: Personal links use 144-bit base64url tokens stored in `tenant_tokens/{token}` that can be rotated anytime from the admin dashboard. Uploaded receipts, utility bills, and DuitNow QR images are stored in `receipt_files` and streamed exclusively through `GET /api/files/:fileId` with header-only Admin Bearer or active `X-Tenant-Token` verification.
- **OCR Guardrails**: OCR runs client-side to avoid sending receipt images to third-party OCR services. Raw OCR text snippets are never saved to Firestore; only compact structured verification metadata is stored in `payment_submission_private`, and payments never affect balances until confirmed by an admin.

## Deployment Notes

House Ledger runs as a single Node.js service (`node server.js`) that serves both the `/api/*` backend and the compiled Vite SPA from `dist/`.

1. **Build & Test**: Run `npm run build` and `npm test` before deploying so `dist/` is fresh and all tests pass.
2. **Firestore Security Rules**: Release `firestore.rules` to the named Firestore Enterprise database (`rent-payment-db`):
   ```bash
   gcloud alpha firebase security-rules release "cloud.firestore/rent-payment-db" \
     --source=firestore.rules --project="<PROJECT_ID>" --quiet
   ```
3. **Cloud Run**: Deploy directly from source with `--no-build` (`.gcloudignore` retains `dist/` and runtime server dependencies while keeping the upload compact). The server binds to `process.env.PORT` (default `8080`) on `0.0.0.0` when `K_SERVICE` is set.
4. **Firebase Auth Authorized Domains**: Ensure the deployed Cloud Run service URLs (and any mapped custom `.cloud.run` domains plus `localhost` for local dev) are authorized in Firebase Auth so Google Sign-In works on `/admin`.
