import { afterEach, describe, expect, it, vi } from "vitest";
import { createVerify, generateKeyPairSync } from "crypto";

vi.mock("server-only", () => ({}));

import { extractSheetId, readSheetTabs, SheetConfigError } from "./google";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
});
const config = { sheetId: "abc123", email: "brics-sync@project.iam.gserviceaccount.com", privateKey };

afterEach(() => vi.unstubAllGlobals());

describe("extractSheetId", () => {
    it("accepts a full link or a bare id", () => {
        expect(extractSheetId("https://docs.google.com/spreadsheets/d/1AbC-x_9/edit#gid=0")).toBe("1AbC-x_9");
        expect(extractSheetId(" 1AbC-x_9 ")).toBe("1AbC-x_9");
    });
});

describe("readSheetTabs", () => {
    it("signs in with a valid signed token and reads every tab in order", async () => {
        const calls: string[] = [];
        vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string, init?: RequestInit) => {
                calls.push(url);
                if (url.startsWith("https://oauth2.googleapis.com/token")) {
                    const assertion = new URLSearchParams(String(init?.body)).get("assertion")!;
                    const [h, c, s] = assertion.split(".");
                    const ok = createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(s, "base64url"));
                    const claims = JSON.parse(Buffer.from(c, "base64url").toString());
                    expect(ok).toBe(true);
                    expect(claims).toMatchObject({ iss: config.email, scope: "https://www.googleapis.com/auth/spreadsheets.readonly" });
                    return new Response(JSON.stringify({ access_token: "tok" }));
                }
                expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer tok");
                if (url.includes("values:batchGet")) {
                    return new Response(
                        JSON.stringify({ valueRanges: [{ values: [["Sales Bill No"], ["001"]] }, {}] })
                    );
                }
                return new Response(
                    JSON.stringify({
                        sheets: [
                            { properties: { title: "Bhadra", index: 1 } },
                            { properties: { title: "Shrawan's", index: 0 } },
                        ],
                    })
                );
            })
        );

        const tabs = await readSheetTabs(config);
        expect(tabs).toEqual([
            { title: "Shrawan's", values: [["Sales Bill No"], ["001"]] },
            { title: "Bhadra", values: [] },
        ]);
        expect(decodeURIComponent(calls[2])).toContain("ranges='Shrawan''s'!A1:AZ2000");
    });

    it("explains a sheet that has not been shared with the service account", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string) =>
                url.includes("oauth2")
                    ? new Response(JSON.stringify({ access_token: "tok" }))
                    : new Response("{}", { status: 403 })
            )
        );
        await expect(readSheetTabs(config)).rejects.toThrow(SheetConfigError);
        await expect(readSheetTabs(config)).rejects.toThrow(/Share the sheet with brics-sync@/);
    });

    it("explains a broken private key", async () => {
        await expect(readSheetTabs({ ...config, privateKey: "not a key" })).rejects.toThrow(/not a valid private key/);
    });
});
