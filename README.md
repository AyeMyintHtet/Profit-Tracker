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

The deployed app can be added to your home screen through **Settings → Home Screen app**. After the app has loaded and cached its files, you can edit drafts offline. Confirm drafts once you reconnect.

Records and drafts are stored in IndexedDB in the current browser. To back up or move your data, go to **Settings → Transfer records** and download a `.txt` backup. Import that file on the destination device. Review the preview before confirming, since import replaces the records and drafts on that device.

## Project layout

| Path | Contents |
| --- | --- |
| `src/pages/` | Overview, entry forms, records, and settings |
| `src/ledger.ts`, `src/money.ts` | Ledger calculations and currency handling |
| `src/storage.ts`, `src/backup.ts` | IndexedDB persistence and backup validation |
| `src/Receipt.tsx`, `src/ReceiptDownload.tsx` | Receipt rendering and JPG downloads |
| `public/` | App icons and web manifest |
| `tests/` | Ledger and storage tests |
