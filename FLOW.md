# Profit Tracker flow and handoff

Read this file with [README.md](README.md) before changing the app. Use the current code and tests to resolve any differences after later changes.

## Working with the owner

- After changes, use `npm run typecheck` and `npm test` as appropriate. The owner does not want the agent to run `npm run build` for testing or start a localhost server. Ask the owner to check the relevant screen on their device.
- Keep completion messages short. List the changed files and the screen to check. Explain implementation details when the owner asks.
- Keep real business records and backups out of Git. Use a separate browser profile or a disposable ledger when testing actions that affect business data.

## Business flow

### Stock purchase and sale

1. Open **Stock → Add stock** to enter the purchase date, product, optional variant and description, purchased quantity, and THB buy price per unit. A blank buy price represents a pending cost. The stock list defaults to **In stock** and offers **All purchases** and search by product or variant.
2. Start an order from **Overview**, **Orders**, or **Stock → Sell from stock**. A regular new order starts empty. Tap **Add item** to add the first line. **Sell from stock** starts with the chosen stock item. Each line can use **From stock** or **Buy for this order**. A stock sale uses an existing purchase ID. A direct purchase creates a purchase record tied to the order line and consumes its quantity in the same confirmation.
   **Add item**, **Add another item**, and the edit icon in each item row open the same full-screen item editor. Changes autosave to the order draft. **Done** and the close icon return to the item list.
3. On-hand quantity is purchased quantity minus confirmed quantities sold. Availability is checked across all lines that use the same purchase and rechecked in the storage transaction before confirmation. Drafts do not reserve stock.
4. On stock details, **Edit stock** changes the purchase date, product, variant, description, quantity, and unit buy price for standalone purchases. The purchase ID and stored cargo cost are preserved. The new quantity must cover units already sold. Purchases created for an order retain **Edit stock costs** in stock details. Edit the order to change its direct-purchase line.
5. **Delete stock** sits beside the edit action. A modal asks for confirmation with equal-width **Cancel** and **Delete stock** buttons. Deletion requires zero sold units and no saved draft referencing the purchase. Storage rechecks the purchase snapshot and references before removing it.

### Order pricing and payment

1. Enter the customer and order date. Customer names are trimmed, normalized, and matched case-insensitively so repeat customers can reuse a record. A confirmed order has one or more lines and a seven-character display ID. Older records can still display their sequential number. Edits retain the order ID and sequence number.
2. Enter each line's customer price per unit in THB or MMK and the quoted rate in MMK per THB as needed. New confirmations require complete MMK and THB totals. MMK uses whole units, THB supports two decimal places, and rates support up to eight decimal places. `money.ts` uses `decimal.js` for conversions and rounds the extended line before adding any round-up.
3. Delivery is entered once per line across all its units. Blank means pending, and `0` means free. A charged delivery amount converts to MMK using the quoted rate and adds to the customer's total. The optional MMK round-up also applies once per line. The optional MMK discount applies to the order total and cannot exceed the total before discount. Legacy order-level delivery, round-up, and cargo fields still have compatibility logic in the ledger.
4. Choose **MMK** or **THB** under **Receipt currency** and choose **Unpaid**, **Partly paid**, or **Fully paid**. **Left to get** uses the order's payment currency. The balance equals the total when unpaid, the entered amount when partly paid, and zero when paid. The amount collected is the total minus that balance. Use **Update balance** to record later payments. MMK orders store `leftMmk`. THB orders store `leftThb` and have zero MMK due.
5. Use **Edit order** for customer, pricing, item, and quantity corrections. The edit restores its own stock allocation for validation and replaces the confirmed order on success. Stale edits and changes that would reverse MMK already exchanged are rejected. If a saved draft uses a direct purchase that the edit would remove, finish or discard that draft before saving the edit.
6. The receipt uses the selected currency for every amount, including delivery and discounts. Earlier THB receipts could use baht for display while payments were tracked in MMK. Those orders retain MMK accounting unless the owner explicitly chooses **Record payments in THB** while editing. An edit is blocked if it would take back MMK already exchanged. Confirmation offers a JPG receipt on **Overview**. **Download receipt** is also available in order details. Tap it to open the design popup, choose **Default** or **BTS design**, then tap **Download**. The designs share the item table and totals, with separate artwork and styles. `receipt-data.ts` builds the filename from the customer and `HC-` receipt number, with characters sanitized for Windows and other file systems.

### Expenses, exchanges, and lifetime balances

- **Overview → General Cost** records a dated description and an actual positive THB expense. Use the pencil to edit those fields or the trash icon to delete the expense after confirming. Finish or discard a saved edit for that expense before deleting it. The lifetime costs and profit recalculate after either change.
- **Overview → Net Profit** opens the exchange history. Enter the MMK remaining **after** an exchange and the actual THB received. The app derives exchanged MMK by subtracting the remaining amount from the available amount. If other activity changes that available balance while an exchange draft is open, refresh its starting balance before confirming.
- Use the pencil on any exchange history entry to edit its date, MMK exchanged, or actual THB received. Saving replaces the same entry and recalculates the lifetime balances. The maximum allowed MMK is the current available balance plus the original exchange amount.
- Use the trash icon to delete an exchange after confirming. Finish or discard its saved edit first. Deleting restores the exchanged MMK to **Available to exchange** and removes the corresponding THB from lifetime receipts and profit.

| Overview metric | Calculation |
| --- | --- |
| Invest | All purchased units at buy cost plus actual cargo cost, recorded order delivery expenses, and general THB expenses. The breakdown shows sold stock, unsold stock, delivery, and general cost. |
| Sell | Lifetime confirmed sales by payment currency, including unpaid amounts. When every order uses MMK for payments, the THB figure shows the quoted equivalent. |
| Suspend | Outstanding balances on confirmed orders, shown separately in MMK and THB. |
| Available to exchange | MMK collected from orders minus MMK already exchanged. THB orders contribute directly to baht income. |
| Net Profit | THB collected directly from orders plus actual THB received from exchanges, minus lifetime investment in THB. The dashboard leaves the value unavailable if investment is unknown or partial. |
| Order profit | Quoted THB sales minus the associated purchase and cargo costs and delivery expense, plus charged delivery and applicable pricing adjustments. Pending delivery or missing purchase costs can leave the order profit unavailable. |

The stock list and stock detail **Unsold value** use remaining quantity and unit buy price. The dashboard's stock investment breakdown includes actual cargo cost.

## Drafts, device data, and backups

- The app uses a per-browser IndexedDB database named `profit-tracker`. It stores the confirmed ledger and drafts in separate object stores. The ledger contains customers, purchases, orders, expenses, and exchanges. Stock quantities and dashboard balances are derived from those records.
- The editor stores draft input as strings so incomplete values and formatting can survive autosave. Writes are queued. Draft revisions, starting snapshots, and IndexedDB transactions guard against stale edits and duplicate confirmation. A successful confirmation posts the ledger and removes the draft together.
- After the installed app has cached its files, users can confirm new orders, stock purchases, general costs, and exchanges offline. **Save draft** remains available for unfinished records. Edits and payment updates can be worked on offline as drafts and confirmed when online. Resume order creation and edit drafts from **Orders**, and balance drafts from the matching order details. Stock, General Costs, and Exchanges each show drafts for their own records.
- **Settings → Transfer records → Download .txt** exports confirmed records and saved drafts as UTF-8 JSON in the version 1 backup format. Import previews the record counts and asks the user to replace the destination ledger and drafts. `backup.ts` validates versions, totals, stock and order references, and available balances before import. Storage applies the replacement as a single transaction. Back up the destination first if it already contains records you need.
- Each browser profile, device, and app origin has its own storage. Keep using the same production URL for normal Vercel updates. Changing the domain or localhost port can open a different database. A Git checkout carries project files. Move business records using the app backup. Font size is a separate local preference in Settings.

### Google Drive backup and restore

1. Open **Settings → Google Drive backup → Connect Google Drive** on [the production site](https://hsuconnection.ayecalc.com/). Choose your Google account and allow access to the app’s backup files. If Drive has no earlier copy, the first backup includes the existing ledger and saved drafts. A new device with earlier Drive backups can preview one before restoring.
2. Confirming a new order, stock purchase, general cost, or exchange saves the ledger change and queues a backup in the same IndexedDB transaction. An unfinished draft can still be saved separately. The app works offline after it has cached its files. It retries when an open app reconnects or when the app is next opened online. The queue survives closing the app. Each successful upload creates a separate, dated `.txt` file containing the full ledger and saved drafts.
3. Tap the badge beside **Profit Tracker** to open backup settings and see the last successful backup time. Edits, deletions, and payment updates are included in the next backup. Use **Back up now** to include them immediately.
4. To restore, connect the same Google account, choose a dated file, and tap **Preview restore**. Review its record and draft counts, then tap **Restore backup**. The app validates the file and rechecks the device records and Drive backup history before replacing the ledger. Replacing the active ledger and saving any previous device data happen in one transaction. Use **Previous device copies** to recover the replaced local records.
5. If Drive changed since the last agreed copy, automatic uploading pauses. Review a Drive backup or choose **Use this device copy** and confirm **Save device copy** to upload a new dated file. Earlier Drive copies remain available. If Google authorization expires or is revoked, use **Reconnect Google Drive** with the same account.

| Badge | Meaning |
| --- | --- |
| **Backup pending** | Changes are saved locally and queued for upload. |
| **Backing up…** | An upload is in progress. |
| **Backed up** | The last eligible changes have reached Drive. |
| **Local changes** | The ledger changed since the last backup. Back up now or wait for the next eligible record. |
| **Action needed** | Open backup settings to reconnect, retry an error, or resolve differing copies. |
| **Drive connected** | An account is connected and the device has yet to upload or restore a backup. |

### Google Cloud and Vercel

#### Google Cloud

1. Open the **Profit Tracker** project (`profit-tracker-516509`). Under **APIs & Services**, enable **Google Drive API** (`drive.googleapis.com`).
2. In **Google Auth Platform → Branding**, use `ayecalc.com` as the authorized domain. Set the homepage to `https://hsuconnection.ayecalc.com/`, the Privacy Policy to `https://hsuconnection.ayecalc.com/privacy.html`, and the Terms of Service to `https://hsuconnection.ayecalc.com/terms.html`. The Overview links to both public pages. [Google branding requirements](https://support.google.com/cloud/answer/15549049)
3. In **Data Access**, configure `https://www.googleapis.com/auth/drive.file` for the app’s backup files. The authorization request also uses `openid` and `email` to identify the connected account. [Google Drive permissions](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
4. In **Clients**, use the **Profit Tracker Web** client of type **Web application**. Its authorized redirect URI is `https://hsuconnection.ayecalc.com/api/google-drive/callback`. Use this client’s ID and secret in Vercel.
5. Under **Audience**, the app is **External** and **In production**. A Google account can connect without being added as a test user. The owner verified sign-in with a second account. Google’s sign-in screen currently shows `ayecalc.com` while app branding is unverified. [Google audience settings](https://support.google.com/cloud/answer/15549945)

#### Vercel

1. Open the **profit-tracker** project. The production domain is `hsuconnection.ayecalc.com`. In **Settings → Environment Variables**, keep `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` as server-side **Production** secrets. Keep the credential values and the downloaded OAuth JSON out of source control. Deploy after changing the variables. [Vercel secret configuration](https://vercel.com/docs/environment-variables/sensitive-environment-variables)
2. The functions in `api/google-drive/` start authorization, receive the callback, and renew access. The Google refresh token is stored in an encrypted, HttpOnly cookie. The browser uses temporary access tokens to transfer backup files directly to and from Drive. OAuth runs on the registered production domain.
3. Keep `rewriteRelativeImportExtensions` enabled in `tsconfig.json` so the deployed JavaScript OAuth routes load their dependencies. The service worker excludes `/api/` navigation from its offline fallback so OAuth requests reach Vercel.

#### Production check

Connect a Google account that was outside the test list. Confirm a test record with the device offline, then reconnect with the app open and check that **Backup pending** changes to **Backed up**. In a separate browser profile or on another device, connect the same account, preview that dated backup, and restore it. Verify the test record and totals.

## Orders on phones and app updates

- Pages with Back navigation share `BackPageTitle` from `components.tsx`. It puts Back on the left and the title in the center using the compact New Order spacing. Details and page actions sit below that row.
- **Orders** searches customer, order number, product, and variant. The filters are **All orders**, **Unpaid** (including partly paid), and **Fully paid**. Orders are shown newest date first.
- At widths of 799px or less, `OrderPages.tsx` measures actual row heights and the space between the list start and the bottom navigation or visual viewport, whichever ends first. This accounts for the app header, page title, saved drafts, search, payment filters, and safe areas. Measurements are refreshed as the viewport size or content changes. The swipe area keeps that height across pages, including the space below a short last page. Very short views still show at least one order. The page controls sit beside **Search orders** and leave the lower area for orders. Swipe left for the next group, swipe right for the previous group, or use the arrows. CSS slides the old and new pages in the swipe direction and respects Reduce Motion. Wider screens use the regular scrolling list.
- `vite.config.ts` generates the production service worker and its offline cache using Vite PWA and Workbox. `AppUpdate.tsx` registers `sw.js` and checks for releases on launch, on return to the foreground, when reconnecting, and every minute while visible and online. A green **update available** badge appears beside Settings when an update is ready.
- Tapping the badge shows **Version Updating**. The app waits for queued saves and checks for any unsaved draft changes before activating the new worker and reloading. A save or activation failure keeps the app open and displays an error. The update uses the same origin and IndexedDB data.
- Verify the update on the same HTTPS deployment URL with two different releases. Open or install the first release with this update feature, save or edit a draft, deploy the second release, reopen the app or wait for the badge, and verify the draft after tapping it. Users on an older release may need to fully close and reopen the app online to pick up the first release containing the badge. This flow uses the existing Vercel hosting. Background phone alerts were discussed as a separate, optional Web Push feature and have not been implemented.

## Implementation history

1. The original app established the React and Vite PWA, IndexedDB ledger, stock and order forms, MMK and THB pricing, lifetime balances, and backup transfer.
2. Early updates refined delivery, discounts, item round-up, stock costs, order entry, and JPG receipts. The repository cleanup removed a stray `.DS_Store`, restored the referenced receipt artwork, and added `README.md`.
3. Stock detail gained a prefilled, autosaving edit flow, followed by guarded deletion. The Delete button moved beside Edit, and the inline confirmation became a popup with equal-width actions.
4. The green update badge and loading screen were added, with draft persistence checked before any update reload.
5. Orders on phones gained height-based swipe pagination. The pager moved to the Search orders heading to free a row at the bottom, and the swipe gained a directional CSS animation.
6. A temporary development control added 15 sample orders for swipe testing. The Settings section, seeding code, and fixture were then removed. Sample records already added to a browser may still be in that browser's ledger alongside any real orders. The generated customer names start with `Sample customer`.
7. The final unused-file audit found no unreferenced project source files, public images, unused imports, or empty project folders.
8. Google Drive backup added optional Google sign-in, durable offline upload, dated restore with a previous device copy, and a header status badge. The Google OAuth app moved from Testing to In production after the Privacy Policy and Terms of Service went live.

## Source map and verification

| Area | Files to read |
| --- | --- |
| Boot, routes, install, and update | `src/main.tsx`, `src/App.tsx`, `src/device.ts`, `src/AppUpdate.tsx`, `vite.config.ts`, `public/manifest.webmanifest` |
| Screens and mobile paging | `src/pages/Overview.tsx`, `src/pages/Entry.tsx`, `src/pages/Records.tsx`, `src/pages/Settings.tsx`, `src/OrderPages.tsx`, `src/components.tsx`, `src/styles.css` |
| Business rules and data | `src/model.ts`, `src/money.ts`, `src/ledger.ts`, `src/storage.ts`, `src/backup.ts`, `src/session.tsx` |
| Google Drive backup | `src/DriveBackup.tsx`, `src/drive-sync.ts`, `src/drive-client.ts`, `api/google-drive/`, `server/google-drive.ts` |
| JPG receipt | `src/ReceiptDownload.tsx`, `src/Receipt.tsx`, `src/receipt-data.ts`, `src/receipt.css`, `src/receipt-bts.css`, `src/receipt-artwork.jpg`, `src/receipt-bts-artwork.jpg` |
| Automated checks | `tests/ledger.test.ts` for business rules, `tests/storage.test.ts` for device persistence and restore, `tests/drive.test.ts` for OAuth, upload retries, and competing Drive copies |

The automated suite uses Node's test runner and `fake-indexeddb`. Physical phone layout, gesture behavior, JPG rendering, and service worker upgrades should be checked on the target phone by the owner.

## Move from Mac to Windows

1. On the Mac, run `git status --short --branch` and confirm that the source you need is committed and available from the branch you will clone, or copy the complete working tree including this `FLOW.md`.
2. To move business records using Drive, check that the device holding them shows **Backed up**. Use **Back up now** if it shows **Local changes**. For a manual transfer, export a `.txt` backup from the browser profile or installed app holding the records and transfer the file separately from the project.
3. On Windows, install Git and Node.js 22.18 or newer. From the project folder in PowerShell, install from the committed lockfile and run the checks below. Install fresh dependencies on Windows instead of copying the Mac's `node_modules` or generated output.

   ```powershell
   git status --short --branch
   node --version
   npm.cmd ci
   npm.cmd run typecheck
   npm.cmd test
   ```

4. To restore from Drive on Windows, open the production site in the intended browser profile and connect the same Google account. For a manual backup, use **Settings → Transfer records → Import .txt** in the browser profile that should hold the data. Verify the record counts, a known order and its balance, on-hand stock, and saved drafts. The owner can use `npm.cmd run dev` with a separate profile for development.
5. Before asking a new agent to edit, open the transferred `Profit Tracker` folder and point it to `FLOW.md` and `README.md`. Have it check the current Git branch and status first. The configured Git remote is [AyeMyintHtet/Profit-Tracker](https://github.com/AyeMyintHtet/Profit-Tracker).
