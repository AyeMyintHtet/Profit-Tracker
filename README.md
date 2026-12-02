# Profit Tracker

Profit Tracker is an installable web app for tracking orders, stock purchases, customer balances, expenses, and currency exchanges in MMK and THB. The Overview shows lifetime balances and amounts available to exchange. Orders can be downloaded as JPG receipts.

## Run locally

Use Node.js 22.18 or newer. Install dependencies and start the Vite development server:

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. Use `npm run typecheck` to check TypeScript and `npm test` to run the ledger and storage tests.

## Offline use and backups

The deployed app can be added to your home screen through **Settings → Home Screen app**. After the app has loaded and cached its files, confirm new orders, stock purchases, general costs, and exchanges offline. You can also save a draft and finish it later.

Open **Settings → Google Drive backup** to connect a Google account. Profit Tracker saves a dated backup after new records are confirmed and uploads pending backups when the app is open and online. The badge beside **Profit Tracker** shows backup progress or when you need to reconnect. To restore on a new phone, connect the same Google account and preview a dated backup. Profit Tracker saves a recovery copy of the device’s existing records and drafts before replacing them.

Use **Settings → Transfer records** to download or import a manual `.txt` backup. Review the preview before importing because that replaces the records and drafts on the device.

Google Drive uses Vercel functions and the production OAuth callback at `https://hsuconnection.ayecalc.com/api/google-drive/callback`. Configure `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` as server-side Production variables and enable the Google Drive API. While the Google OAuth app is in Testing, add each test account under **Google Auth Platform → Audience**.

## Project layout

| Path | Contents |
| --- | --- |
| `src/pages/` | Overview, entry forms, records, and settings |
| `src/ledger.ts`, `src/money.ts` | Ledger calculations and currency handling |
| `src/storage.ts`, `src/backup.ts` | IndexedDB persistence and backup validation |
| `src/Receipt.tsx`, `src/ReceiptDownload.tsx` | Receipt rendering and JPG downloads |
| `public/` | App icons and web manifest |
| `tests/` | Ledger and storage tests |
