# Profit Tracker

Profit Tracker is an installable web app for tracking orders, stock purchases, customer balances, expenses, and currency exchanges in MMK and THB. The Overview shows lifetime balances and amounts available to exchange. Orders can be downloaded as JPG receipts.

## Run locally

Use Node.js 22.18 or newer. Install dependencies and start the Vite development server:

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. Use `npm run typecheck` to check TypeScript and `npm test` to run the ledger, storage, and Google Drive tests.

## Offline backup and restore

Open [Profit Tracker](https://hsuconnection.ayecalc.com/) and go to **Settings → Google Drive backup → Connect Google Drive**. Sign in with your Google account and grant permission. The first backup includes existing device records if the account has no previous Profit Tracker backup.

After the app has loaded and cached its files, you can confirm new orders, stock purchases, general costs, and exchanges offline. Records appear on the device immediately. **Backup pending** means they are waiting for upload. When you reconnect with the app open, or next open the app online, it uploads a dated copy of the full ledger and saved drafts. **Backed up** means the latest eligible ledger changes are in Drive. Use **Back up now** for edits, deletions, or payment updates you want backed up before the next new record.

To restore, connect the same Google account, select a dated copy, and tap **Preview restore**. Review the counts before tapping **Restore backup**. Profit Tracker preserves any existing records and drafts under **Previous device copies** before replacing the active ledger. **Action needed** opens backup settings so you can reconnect, retry, or choose between device and Drive copies.

**Settings → Transfer records** also supports manual `.txt` download and import. You can install the app through **Settings → Home Screen app**.

## Google Cloud and Vercel setup

1. In Google Cloud, use **Profit Tracker** (`profit-tracker-516509`) with the **Google Drive API** enabled. In **Google Auth Platform**, the audience is **External** and **In production**, so users can connect without joining a test list. Branding uses the [homepage](https://hsuconnection.ayecalc.com/), [Privacy Policy](https://hsuconnection.ayecalc.com/privacy.html), and [Terms of Service](https://hsuconnection.ayecalc.com/terms.html) on the authorized domain `ayecalc.com`. [Google audience settings](https://support.google.com/cloud/answer/15549945)
2. The **Profit Tracker Web** OAuth client is a **Web application**. Its authorized redirect URI is `https://hsuconnection.ayecalc.com/api/google-drive/callback`. The app requests `openid` and `email` for account identity and `https://www.googleapis.com/auth/drive.file` for access to its Drive backup files. [Google Drive permissions](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
3. In the Vercel **profit-tracker** project, set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` as server-side **Production** secrets under **Settings → Environment Variables**. Deploy after changing them. Keep the credential values and downloaded OAuth JSON out of Git. [Vercel secret configuration](https://vercel.com/docs/environment-variables/sensitive-environment-variables)

See [FLOW.md](FLOW.md#google-cloud-and-vercel) for the setup details, conflict handling, and production checks.

## Project layout

| Path | Contents |
| --- | --- |
| `src/pages/` | Overview, entry forms, records, and settings |
| `src/ledger.ts`, `src/money.ts` | Ledger calculations and currency handling |
| `src/storage.ts`, `src/backup.ts` | IndexedDB persistence and backup validation |
| `src/Receipt.tsx`, `src/ReceiptDownload.tsx` | Receipt rendering and JPG downloads |
| `public/` | App icons, web manifest, and legal pages |
| `tests/` | Ledger, storage, and Google Drive tests |
