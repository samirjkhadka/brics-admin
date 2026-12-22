/**
 * Netlify scheduled function: once a day, asks the app to sync bills from the Google Sheet.
 * Needs CRON_SECRET and the GOOGLE_* settings in Netlify. Netlify sets URL to the site's address.
 */
const nightlySheetSync = async () => {
    const base = process.env.URL;
    const secret = process.env.CRON_SECRET;
    if (!base || !secret) {
        console.error("nightly-sheet-sync: URL or CRON_SECRET is not set");
        return;
    }

    const res = await fetch(`${base}/api/sync/sheets`, {
        headers: { Authorization: `Bearer ${secret}` },
    });
    const body = await res.text();
    if (!res.ok) {
        console.error(`nightly-sheet-sync: failed (${res.status}) ${body}`);
        return;
    }
    console.log(`nightly-sheet-sync: ok ${body}`);
};

export default nightlySheetSync;

// 19:45 UTC = 01:30 Nepal time, before the 02:00 backup so the backup includes the night's sync.
export const config = { schedule: "45 19 * * *" };
