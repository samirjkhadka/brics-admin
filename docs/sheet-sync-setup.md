# Google Sheet sync: setup guide

The app reads your bills from your Google Sheet every night at 01:30 (Nepal time), and whenever you press **Sync now** on the **Sheet Sync** page. It can only read the sheet; it never changes it.

Setup takes about 15 minutes and is done once.

## 1. Add two columns to the sheet

In **every monthly tab**, add two columns anywhere in the header row, spelled exactly:

| Header | What to type |
|---|---|
| `Purchased From` | The supplier's name |
| `Input VAT` | The VAT figure on the supplier's invoice |

Leave the other headers exactly as they are, including the spelling "Recieved". Old months can stay blank for now; those bills show "supplier unknown".

## 2. Create the Google "robot" account (service account)

1. Open <https://console.cloud.google.com> and sign in with any Google account (your own is fine).
2. At the top, open the project picker → **New project** → name it `BRICS Sync` → **Create**, and make sure it is selected.
3. Menu → **APIs & Services** → **Library** → search **Google Sheets API** → **Enable**.
4. Menu → **APIs & Services** → **Credentials** → **Create credentials** → **Service account**. Name it `brics-sync`, click **Create and continue**, skip the optional steps, click **Done**.
5. Click the new service account → **Keys** tab → **Add key** → **Create new key** → **JSON** → **Create**. A `.json` file downloads.
6. Open that file in Notepad. You need two values from it:
   - `client_email`, which looks like `brics-sync@brics-sync-123456.iam.gserviceaccount.com`
   - `private_key`, the long text from `-----BEGIN PRIVATE KEY-----` to `-----END PRIVATE KEY-----\n`

Treat the key file like a password: don't email it or put it in the sheet. Delete it from Downloads once step 4 is done (you can create a new key later if needed).

## 3. Share the sheet with the robot account

In Google Sheets: **Share** → paste the `client_email` → set **Viewer** → untick "Notify people" → **Share**.

## 4. Add the settings in Netlify

Netlify → your site → **Site configuration** → **Environment variables** → **Add a variable**, for each:

| Key | Value |
|---|---|
| `GOOGLE_SHEET_ID` | The sheet's link (the whole `https://docs.google.com/spreadsheets/d/…` link is fine) |
| `GOOGLE_SA_EMAIL` | `client_email` from the key file |
| `GOOGLE_SA_PRIVATE_KEY` | `private_key` from the key file, copied exactly as it appears between the quotes (the `\n` characters are fine) |
| `CRON_SECRET` | Any long random text (already needed for backups; skip if set) |

Then **Deploys** → **Trigger deploy** → **Deploy site**, so the new settings take effect.

Netlify limits all environment variables for the site's functions to about 4 KB in total. The private key is about 1.7 KB, so this fits, but avoid adding large unrelated values.

## 5. Update the database

From the project folder, once, before the first sync:

```powershell
npx prisma migrate deploy
```

## 6. First sync

1. Open the app → **Sheet Sync** → **Sync now**.
2. If a yellow box says bills were entered in the app, check whether those sales are also in the sheet. If so, void or delete the app copies, or they are counted twice.
3. Check **Sync issues**:
   - **Not synced**: the row could not be read (for example a missing date or amount). Fix the row in the sheet and sync again.
   - **Check**: the row was synced, but something looks off (for example VAT that differs from the calculation, or a travel date before the sales date).
4. Answer any **Are these the same?** questions. "Same" merges the two names and remembers the spelling for future syncs.
5. Compare the **Sales total check**: the sheet total and the app total for the open year should match.

## Day to day

- Keep entering bills in the sheet as usual. Correct mistakes in the sheet, not in the app.
- Deleting a row in the sheet voids that bill in the app at the next sync; putting the row back restores it.
- If more than a quarter of the bills suddenly disappear (for example a tab was renamed so its header no longer matches), the sync refuses to remove them and shows an error instead.
