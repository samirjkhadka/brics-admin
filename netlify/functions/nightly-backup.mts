/**
 * Netlify scheduled function: once a day, asks the app to email a full data backup.
 * Needs CRON_SECRET, BACKUP_EMAIL (or ADMIN_EMAIL) and the EMAIL_* settings in Netlify.
 * Netlify sets URL to the site's main address.
 */
const nightlyBackup = async () => {
    const base = process.env.URL;
    const secret = process.env.CRON_SECRET;
    if (!base || !secret) {
        console.error("nightly-backup: URL or CRON_SECRET is not set");
        return;
    }

    const res = await fetch(`${base}/api/export/backup`, {
        headers: { Authorization: `Bearer ${secret}` },
    });
    const body = await res.text();
    if (!res.ok) {
        console.error(`nightly-backup: failed (${res.status}) ${body}`);
        return;
    }
    console.log(`nightly-backup: ok ${body}`);
};

export default nightlyBackup;

// 20:15 UTC = 02:00 Nepal time.
export const config = { schedule: "15 20 * * *" };
