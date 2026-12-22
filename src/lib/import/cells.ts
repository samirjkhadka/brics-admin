/**
 * Plain spreadsheet cell parsers shared by the Excel bulk upload (browser) and the
 * Google Sheet sync (server). Date parsing takes the calendar functions of the side
 * it runs on, because the Nepali calendar helpers differ between browser and server.
 */

export function isEmptyOrDash(value: unknown): boolean {
    const s = String(value ?? "").trim();
    return !s || s === "-";
}

/** Parses "Rs 13,000.00", plain numbers, and Excel serials. */
export function parseNprAmount(value: unknown): number {
    if (value == null || isEmptyOrDash(value)) return 0;
    if (typeof value === "number") return value;
    const str = String(value).trim();
    const cleaned = str.replace(/Rs\.?\s*/gi, "").replace(/,/g, "").trim();
    const n = parseFloat(cleaned);
    return isNaN(n) ? 0 : n;
}

function isLikelyBsYear(year: number): boolean {
    return year >= 2080 && year <= 2099;
}

export type CalendarFns = {
    adToBs: (d: Date) => string;
    bsStringToAd: (bs: string) => string;
    formatAdDateLocal: (d: Date) => string;
};

/** Builds a parser for a date cell that may be AD (2026-…) or BS (2083-…). */
export function createImportDateParser(cal: CalendarFns) {
    return function parseImportDate(value: unknown): { ad: string; bs: string } {
        if (isEmptyOrDash(value)) return { ad: "", bs: "" };

        if (typeof value === "number") {
            const date = new Date(Math.round((value - 25569) * 86400 * 1000));
            const ad = cal.formatAdDateLocal(date);
            const year = parseInt(ad.split("-")[0], 10);
            // Excel/CSV often stores BS dates (2083-…) as serials interpreted as AD year 2083+
            if (isLikelyBsYear(year)) {
                const bs = ad;
                const convertedAd = cal.bsStringToAd(bs);
                return { ad: convertedAd, bs };
            }
            try {
                return { ad, bs: cal.adToBs(date) };
            } catch {
                return { ad, bs: "" };
            }
        }

        const str = String(value).trim();
        const isoMatch = str.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
        if (isoMatch) {
            const year = parseInt(isoMatch[1], 10);
            const month = isoMatch[2].padStart(2, "0");
            const day = isoMatch[3].padStart(2, "0");
            if (isLikelyBsYear(year)) {
                const bs = `${year}-${month}-${day}`;
                try {
                    return { ad: cal.bsStringToAd(bs), bs };
                } catch {
                    return { ad: "", bs: "" };
                }
            }
            const ad = `${year}-${month}-${day}`;
            try {
                return { ad, bs: cal.adToBs(new Date(ad)) };
            } catch {
                return { ad, bs: "" };
            }
        }

        const d = new Date(str);
        if (!isNaN(d.getTime())) {
            const ad = cal.formatAdDateLocal(d);
            try {
                return { ad, bs: cal.adToBs(d) };
            } catch {
                return { ad, bs: "" };
            }
        }

        return { ad: "", bs: "" };
    };
}

/** Passenger cell → JSON list. Supports "NAME * 2" (passenger count) and comma-separated names. */
export function parseClientName(value: unknown): string {
    const raw = String(value || "").trim();
    if (!raw) return JSON.stringify([{ name: "Unknown", ticketNo: "" }]);
    if (raw.startsWith("[")) return raw;

    const countMatch = raw.match(/^(.+?)\s*\*\s*(\d+)\s*$/);
    if (countMatch) {
        const name = countMatch[1].trim();
        const count = parseInt(countMatch[2], 10);
        const passengers = Array.from({ length: Math.max(1, count) }, () => ({
            name,
            ticketNo: "",
        }));
        return JSON.stringify(passengers);
    }

    const names = raw.split(",").map((n) => n.trim()).filter(Boolean);
    if (names.length > 1) {
        return JSON.stringify(names.map((name) => ({ name, ticketNo: "" })));
    }

    return JSON.stringify([{ name: raw, ticketNo: "" }]);
}
