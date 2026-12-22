import "server-only";
import { createSign } from "crypto";
import type { SheetTab } from "./parse";

/**
 * Read-only Google Sheets access through a service account. The owner shares the
 * sheet with the service account's email, like sharing with a colleague (Viewer).
 *
 * Settings (Netlify environment variables):
 *   GOOGLE_SHEET_ID            the long id in the sheet's link, or the whole link
 *   GOOGLE_SA_EMAIL            the service account's email (client_email in its key file)
 *   GOOGLE_SA_PRIVATE_KEY      private_key from the key file; "\n" sequences are accepted
 */

const SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";

export class SheetConfigError extends Error {}

export type SheetConfig = { sheetId: string; email: string; privateKey: string };

/** Accepts a bare id or a full https://docs.google.com/spreadsheets/d/<id>/edit link. */
export function extractSheetId(value: string): string {
    const m = value.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]+)/);
    return (m ? m[1] : value).trim();
}

export function getSheetConfig(): SheetConfig | null {
    const sheetId = process.env.GOOGLE_SHEET_ID?.trim();
    const email = process.env.GOOGLE_SA_EMAIL?.trim();
    const privateKey = process.env.GOOGLE_SA_PRIVATE_KEY?.replace(/\\n/g, "\n").trim();
    if (!sheetId || !email || !privateKey) return null;
    return { sheetId: extractSheetId(sheetId), email, privateKey };
}

/** What the sync page shows about the setup, without revealing the key. */
export function describeSheetConfig() {
    return {
        sheetIdSet: Boolean(process.env.GOOGLE_SHEET_ID?.trim()),
        serviceAccountEmail: process.env.GOOGLE_SA_EMAIL?.trim() || null,
        privateKeySet: Boolean(process.env.GOOGLE_SA_PRIVATE_KEY?.trim()),
    };
}

const b64url = (input: string | Buffer) =>
    Buffer.from(input).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

async function getAccessToken(config: SheetConfig): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = b64url(
        JSON.stringify({ iss: config.email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })
    );
    let signature: string;
    try {
        signature = b64url(createSign("RSA-SHA256").update(`${header}.${claims}`).sign(config.privateKey));
    } catch {
        throw new SheetConfigError("GOOGLE_SA_PRIVATE_KEY is not a valid private key. Copy the whole private_key value from the key file.");
    }

    const res = await fetch(TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion: `${header}.${claims}.${signature}`,
        }),
        cache: "no-store",
    });
    if (!res.ok) {
        throw new SheetConfigError(
            `Google refused the service account sign-in (${res.status}). Check GOOGLE_SA_EMAIL and GOOGLE_SA_PRIVATE_KEY.`
        );
    }
    const body = (await res.json()) as { access_token?: string };
    if (!body.access_token) throw new SheetConfigError("Google returned no access token");
    return body.access_token;
}

async function sheetsGet<T>(url: string, token: string, sheetEmail: string): Promise<T> {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    if (res.status === 403 || res.status === 404) {
        throw new SheetConfigError(
            `The app cannot open the sheet (${res.status}). Share the sheet with ${sheetEmail} as Viewer, and check GOOGLE_SHEET_ID.`
        );
    }
    if (!res.ok) throw new Error(`Google Sheets error ${res.status}`);
    return (await res.json()) as T;
}

/** Reads every tab's cells as displayed in Google Sheets (formatted text). */
export async function readSheetTabs(config: SheetConfig): Promise<SheetTab[]> {
    const token = await getAccessToken(config);
    const base = `${SHEETS_API}/${encodeURIComponent(config.sheetId)}`;

    const meta = await sheetsGet<{ sheets?: { properties: { title: string; index: number } }[] }>(
        `${base}?fields=sheets.properties(title,index)`,
        token,
        config.email
    );
    const titles = (meta.sheets ?? [])
        .map((s) => s.properties)
        .sort((a, b) => a.index - b.index)
        .map((p) => p.title);
    if (titles.length === 0) return [];

    const params = new URLSearchParams({ valueRenderOption: "FORMATTED_VALUE", majorDimension: "ROWS" });
    for (const t of titles) params.append("ranges", `'${t.replace(/'/g, "''")}'!A1:AZ2000`);
    const data = await sheetsGet<{ valueRanges?: { values?: unknown[][] }[] }>(
        `${base}/values:batchGet?${params.toString()}`,
        token,
        config.email
    );

    return titles.map((title, i) => ({
        title,
        values: (data.valueRanges?.[i]?.values ?? []).map((row) => row.map((c) => String(c ?? ""))),
    }));
}
