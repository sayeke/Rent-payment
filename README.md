# C-20-24 — Rent & Bills

A shared MYR rent and utility ledger for housemates at **C-20-24**. Built for a single house admin to track monthly rent, shared bills, upfront reimbursements, security deposits, and payment receipts, while giving every housemate one simple shared link where they can tap their name to check details, view DuitNow payment info, and upload receipts.

All monetary calculations use exact integer **sen** (1 MYR = 100 sen) to avoid floating-point drift.

## Features

- **Single Shared Link (`/` → `/tenant/<name>`)**: Share one link with everyone. On the main overview, housemates see clean totals first, tap **Details** to expand the itemized breakdown, and click their name to jump straight to their own page (`/tenant/danish`, `/tenant/atie`, etc.) to pay or upload receipts. Legacy `/t/:token` links remain supported as a fallback.
- **Monthly Rent & Billing Cycles (`YYYY-MM`)**: Manage open/closed monthly cycles (Malaysia time, `Asia/Kuala_Lumpur`), starting from **January 2027** for fresh ledgers, with selective balance rollover and safe **Delete Month** support in Admin.
- **Fixed Shared Bills**: Define recurring shared templates (e.g., WiFi) with customizable participant lists and per-tenant overrides that carry into new cycles automatically.
- **Variable Monthly Bills & Bill Proof**: Log variable utilities (TNB, Syabas, Indah Water, etc.) with optional image/PDF bill proof attachments that housemates can view directly in-app.
- **Misc Charges, Credits & Housemate Reimbursements**: Add individual charges/credits or record shared upfront purchases paid by a housemate so the payer is automatically credited while participants share the cost.
- **Smart Rounding**: Supports `smart` rounding (keeps `.x0–.x5` as-is, rounds `.x6–.x9` up to the next 10 sen), `exact` sen splits, `round_up_10`, and manual per-tenant overrides.
- **Security Deposit Pool & Buy-In Redistribution**: Append-only deposit ledger per housemate. When a new tenant moves in and pays their deposit (e.g., `RM 1,050`), confirming the payment (or running **Split New Tenant Deposit** in Admin) updates everyone's held deposit equally (`RM 1,400 → RM 1,050`, pool unchanged at `RM 4,200`) and displays each existing holder's payout (`Gets +RM 350.00`).
- **Move-In Packages & Move-Out Settlement**: Apply configurable move-in fee templates (e.g., TA fee, deposit, locker key) when onboarding a tenant, and settle deposits against unpaid balances/deductions on move-out.
- **DuitNow QR & Bank Transfer Sheet**: Available directly via **How to Pay** on the main page and inside each housemate view, with QR save-to-photos and one-tap copy for payee, bank, account number, DuitNow ID, and exact amount due.
- **Client-Side Receipt OCR Assist**: Uploaded PNG, JPEG, WebP, or PDF bank transfer receipts are compressed and scanned locally in the browser using `tesseract.js` and `pdfjs-dist` to extract amount, payee match, transaction status, reference ID, and duplicate flags. **OCR is strictly assist-only** — every submission enters `PENDING_REVIEW` (`confirmedAmountSen: 0`) and requires manual confirmation (full, partial, reject, or reverse) by the admin before updating the ledger.

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide Icons, Firebase Web SDK (Google Sign-In + Firestore realtime sync), Tesseract.js, PDF.js
- **Backend**: Node.js 22+ (ESM), Express 4, Firebase Admin SDK (`firebase-admin`)
- **Database**: Cloud Firestore Enterprise (named database `rent-payment-db`)
- **Tests**: Vitest

## Project Structure

```text
.
├── index.html                  # Vite SPA entry HTML (favicon, title, theme color)
├── server.js                   # Express server + static SPA hosting from dist/
├── shared/
│   ├── types.ts                # Shared domain types (cycles, bills, submissions, deposits)
│   ├── money.ts                # MYR / sen formatting and parsing helpers
│   ├── rounding.ts             # Smart, exact, and round-up-10 split algorithms
│   ├── calculator.ts           # Statement, overview, rollover, move-out, and deposit split engine
│   └── __tests__/              # Unit tests for calculator and rounding
├── server/
│   ├── firebaseAdmin.js        # Firebase Admin init, ID token verification, DTO projections
│   ├── bootstrap.js            # Idempotent settings, payment instructions, and January start cycle
│   ├── domain.js               # Pure JS mirror of shared/ math for Node runtime
│   ├── storage.js              # Binary file validation, SHA-256 hashing, and Firestore blob storage
│   ├── routes/
│   │   ├── public.js           # /api/health, /api/house/*, /api/tenants/:id/*, /api/files/:fileId
│   │   └── admin.js            # Authenticated /api/admin/* endpoints
│   └── __tests__/              # Server domain unit tests
├── src/
│   ├── App.tsx                 # Client router (/, /tenant/:slug, /t/:token, /admin)
│   ├── lib/
│   │   ├── firebase.ts         # Firebase Web SDK setup (Auth + named Firestore DB)
│   │   ├── api.ts              # Typed REST client
│   │   └── useHouseData.ts     # Realtime Firestore listener + payment-info sync
│   ├── ocr/                    # Client-side compression, preprocessing, parser, and worker
│   ├── pages/
│   │   ├── HouseHomeView.tsx   # Main shared overview (/)
│   │   ├── TenantView.tsx      # Housemate page (/tenant/:slug)
│   │   └── AdminView.tsx       # Admin console (/admin)
│   └── components/
│       ├── admin/              # Overview, Bills, Receipts, Tenants, Deposits, Settings, Modals
│       ├── tenant/             # Hero card, Breakdown, DuitNow sheet, Upload sheet, History, Deposit
│       └── shared/             # HouseLogo, MoneyText, StatusPill, ModalSheet, FileViewerModal, tenantSlug
├── public/
│   ├── favicon.svg             # C-20-24 tab icon
│   └── pdf.worker.min.mjs      # Bundled PDF.js worker
├── firestore.rules             # Firestore security rules (read-only public ledger, server-only writes)
├── firebase-blueprint.json     # Firestore collection schema reference
└── firebase-applet-config.json # Firebase Web App + named Firestore database configuration
```

## Local Development

```bash
# Clone onto any machine
git clone https://github.com/sayeke/Rent-payment.git
cd Rent-payment

# Install dependencies (npm or bun)
npm install

# Run unit tests
npm test

# Type-check and build production frontend into dist/
npm run build

# Run frontend and backend in development (two terminals)
npm run dev:client
npm run dev:server
```

- **Local UI preview without Google Cloud credentials**: `npx vite preview --port 8081` connects directly to live public Firestore reads (no writes).
- **Full local server with writes**: authenticate once with `gcloud auth application-default login` and run `npm start` (default port `8080`, or set `PORT=8081` if `8080` is busy).
- **Re-sync PDF.js worker after upgrading `pdfjs-dist`**: `npm run prepare:pdf-worker`.

## Security Model

- **Server-Owned Writes**: Every database mutation goes through Express (`firebase-admin`). `firestore.rules` denies all client SDK `create`, `update`, and `delete` operations across every collection.
- **Admin Authentication**: All `/api/admin/*` routes verify a Firebase Auth Google Sign-In ID token via `adminAuth.verifyIdToken`, require `email_verified === true`, and check the email against the server-only `admin_config/access` allowlist.
- **Private Collections**: `admin_config`, `tenant_tokens`, `payment_submission_private`, `receipt_files`, and `settings/payment_instructions` return `allow read, write: if false` to the client Firestore SDK. Public collections record `'House Admin'` as the actor label.
- **OCR Guardrails**: OCR runs strictly client-side and never auto-confirms payments. Raw OCR text snippets are never persisted to Firestore.

## Deploying to Google Cloud Run

> **Starter Tier Note:** Project `local-flames-l3x0l` is on Google Cloud's billing-free **Starter Tier** (`runSaasUserFreeTier`), which blocks direct Cloud Run deploys using personal `gcloud auth login` credentials (`PERMISSION_DENIED: Deployments using end-user credentials are not allowed for this account`).
>
> - **Stay 100% billing-free:** Run the deploy commands below from the original managed VM/platform that provisioned `local-flames-l3x0l`.
> - **Deploy from your own PC or Cloud Shell:** Link a billing account first at [Cloud Billing for `local-flames-l3x0l`](https://console.cloud.google.com/billing/linkedaccount?project=local-flames-l3x0l), then run the commands below.

See [PROJECT_SUMMARY.md](./PROJECT_SUMMARY.md) for the complete architecture and agent handoff runbook.

### Prerequisites

The `gcloud beta` component is required for `--no-build` deploys:

```bash
gcloud components install beta --quiet
```

*(On Windows in non-interactive shells, if bundled Python blocks self-updating, copy it first with `gcloud components copy-bundled-python`, set `CLOUDSDK_PYTHON` to the printed path, and re-run `gcloud components install beta --quiet`.)*

### Build & Deploy

```bash
git clone https://github.com/sayeke/Rent-payment.git
cd Rent-payment
# (On future updates: git pull)
npm install
npm test
npm run build

# Update existing service (rent-payment-7bj3rajp3q-as.a.run.app)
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
```

*(Optional: to get a new URL starting with `c-20-24-...`, replace `rent-payment` with `c-20-24` in the command above, then add the printed `.a.run.app` domain under **Firebase Console → Authentication → Settings → Authorized domains** so Admin Google Sign-In works on it.)*

### Post-Deploy Checks

1. Verify `GET <url>/api/health` returns `{"ok":true,"databaseId":"rent-payment-db"}`.
2. Verify `GET <url>/api/house/overview` returns HTTP `200` with `house.houseName === "C-20-24"` (this auto-migrates `settings/house.houseName` if still `"House Ledger"`).
3. If `firestore.rules` changed, release it to the named database:
   ```bash
   gcloud alpha firebase security-rules release "cloud.firestore/rent-payment-db" \
     --source=firestore.rules \
     --project=local-flames-l3x0l \
     --quiet
   ```
4. Sign in at `<url>/admin`, select **December 2026** (if still present), and click **Delete Month** so **January 2027** is your first month.

Note: `.gcloudignore` keeps `dist/` and pure-JS runtime dependencies (`express`, `firebase-admin`) while excluding dev/browser-only packages so the `--no-build` source upload stays compact and free of platform-specific `.node` binaries.
