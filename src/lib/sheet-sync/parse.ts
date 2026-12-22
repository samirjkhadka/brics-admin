import { calculateTax } from "@/lib/utils/calculations";
import { adToBs, bsStringToAd, formatAdDateLocal } from "@/lib/utils/nepali-calendar";
import {
    createImportDateParser,
    isEmptyOrDash,
    parseClientName,
    parseNprAmount,
} from "@/lib/import/cells";
import { cleanName } from "./names";

/** Server-side: the sync runs on the server, so it uses the server calendar functions. */
const parseImportDate = createImportDateParser({ adToBs, bsStringToAd, formatAdDateLocal });

export type SheetTab = { title: string; values: string[][] };

export type SyncIssueInput = {
    level: "ERROR" | "WARNING";
    tab?: string | null;
    row?: number | null;
    billNo?: string | null;
    message: string;
};

export type ParsedSheetBill = {
    tab: string;
    /** 1-based row number as shown in Google Sheets. */
    row: number;
    salesBillNo: string;
    billSequence: number | null;
    salesDate: string;
    salesDateBS: string;
    partyName: string;
    passengerNames: string;
    sector: string;
    travelDate: string | null;
    travelDateBS: string | null;
    purchaseInvoiceNo: string;
    purchaseDate: string | null;
    purchaseDateBS: string | null;
    purchaseAmount: number;
    /** As typed in "Purchased From"; empty when the column is missing or blank. */
    purchasePartyName: string;
    inputVatAmount: number;
    salesAmount: number;
    exemptAmount: number;
    taxableAmount: number;
    vatAmount: number;
    remarks: string | null;
    purchaseBillDone: boolean;
    /** Bill number of the booking's first row when the booking is split across several bills. */
    bookingLeaderBillNo: string | null;
};

export type ParsedSheet = {
    bills: ParsedSheetBill[];
    issues: SyncIssueInput[];
    billTabs: string[];
    ignoredTabs: string[];
    rowsRead: number;
    /** Bill numbers on rows that could not be read: never treated as removed from the sheet. */
    unreadableBillNos: string[];
};

type Field =
    | "purchaseDateBS"
    | "purchaseDate"
    | "purchaseInvoiceNo"
    | "purchaseAmount"
    | "purchasePartyName"
    | "inputVat"
    | "salesDate"
    | "salesBillNo"
    | "passengerNames"
    | "partyName"
    | "sector"
    | "travelDate"
    | "bookingAmount"
    | "billAmount"
    | "exempt"
    | "taxable"
    | "outputVat"
    | "remarks"
    | "otherRemarks"
    | "purchaseBillDone";

/** Sheet headers, lower case with single spaces. Spellings follow the owner's sheet. */
const HEADERS: Record<string, Field> = {
    "purchase bill date (bs)": "purchaseDateBS",
    "purchase bill date (ad)": "purchaseDate",
    "bill date (bs)": "purchaseDateBS",
    "bill date (ad)": "purchaseDate",
    "purchase invoice no": "purchaseInvoiceNo",
    "purchase amount": "purchaseAmount",
    "purchased from": "purchasePartyName",
    "input vat": "inputVat",
    "sales date": "salesDate",
    "sales bill no": "salesBillNo",
    "pax name": "passengerNames",
    "client name": "passengerNames",
    party: "partyName",
    sector: "sector",
    "travel date": "travelDate",
    "sale amount": "bookingAmount",
    "segregate of sales amount as per bill": "billAmount",
    exempt: "exempt",
    taxable: "taxable",
    "output vat": "outputVat",
    remarks: "remarks",
    "other remarks": "otherRemarks",
    "purchase bill done": "purchaseBillDone",
};

const REQUIRED: Field[] = ["salesBillNo", "partyName", "salesDate", "billAmount"];

const MONTH_ALIASES: [number, string[]][] = [
    [1, ["BAISAKH", "BAISHAKH", "BAISAKHA"]],
    [2, ["JESTHA", "JETH", "JESTH"]],
    [3, ["ASHADH", "ASHAD", "ASAR", "ASADH", "ASHAR"]],
    [4, ["SHRAWAN", "SAWAN", "SAUN", "SRAWAN", "SHRAVAN"]],
    [5, ["BHADRA", "BHADAU"]],
    [6, ["ASHWIN", "ASOJ", "ASWIN"]],
    [7, ["KARTIK", "KATTIK"]],
    [8, ["MANGSIR", "MANSIR", "MARGA"]],
    [9, ["POUSH", "PUSH", "PAUSH", "POUS"]],
    [10, ["MAGH"]],
    [11, ["FALGUN", "FAGUN", "PHALGUN"]],
    [12, ["CHAITRA", "CHAIT", "CHAITA"]],
];

/** BS month a tab is named after ("Shrawan 2083" → 4), or null when unclear. */
export function detectTabMonth(title: string): number | null {
    const words = title.toUpperCase().split(/[^A-Z]+/).filter(Boolean);
    const hits = new Set<number>();
    for (const [month, names] of MONTH_ALIASES) {
        if (words.some((w) => names.includes(w))) hits.add(month);
    }
    return hits.size === 1 ? [...hits][0] : null;
}

function normalizeHeader(h: string): string {
    return h.trim().toLowerCase().replace(/\s+/g, " ");
}

function findHeaderRow(values: string[][]): { index: number; columns: Map<Field, number> } | null {
    for (let i = 0; i < Math.min(values.length, 5); i++) {
        const columns = new Map<Field, number>();
        values[i].forEach((cell, col) => {
            const field = HEADERS[normalizeHeader(String(cell ?? ""))];
            if (field && !columns.has(field)) columns.set(field, col);
        });
        if (REQUIRED.every((f) => columns.has(f))) return { index: i, columns };
    }
    return null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => `Rs ${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function bsMonth(bs: string): number | null {
    const m = bs.match(/^\d{4}-(\d{1,2})-/);
    return m ? parseInt(m[1], 10) : null;
}

type Entry = { bill: ParsedSheetBill | null; bookingAmount: number | null; leaderIndex: number | null };

export function parseSheet(tabs: SheetTab[]): ParsedSheet {
    const result: ParsedSheet = {
        bills: [],
        issues: [],
        billTabs: [],
        ignoredTabs: [],
        rowsRead: 0,
        unreadableBillNos: [],
    };

    for (const tab of tabs) {
        const header = findHeaderRow(tab.values);
        if (!header) {
            result.ignoredTabs.push(tab.title);
            continue;
        }
        result.billTabs.push(tab.title);
        const tabMonth = detectTabMonth(tab.title);
        const entries: Entry[] = [];
        let leaderIndex: number | null = null;

        for (let i = header.index + 1; i < tab.values.length; i++) {
            const cells = tab.values[i] ?? [];
            const rowNo = i + 1;
            const get = (f: Field): string => {
                const col = header.columns.get(f);
                if (col == null) return "";
                const v = String(cells[col] ?? "").trim();
                return isEmptyOrDash(v) ? "" : v;
            };

            if (cells.every((c) => isEmptyOrDash(c))) continue;
            const billNo = get("salesBillNo");
            const partyRaw = get("partyName");
            // Totals, notes and separator rows carry neither a bill number nor a customer.
            if (!billNo && !partyRaw) continue;
            result.rowsRead++;

            const issue = (level: SyncIssueInput["level"], message: string) =>
                result.issues.push({ level, tab: tab.title, row: rowNo, billNo: billNo || null, message });

            const bookingAmountRaw = get("bookingAmount");
            const startsBooking = bookingAmountRaw !== "";
            if (startsBooking) leaderIndex = entries.length;
            const entry: Entry = {
                bill: null,
                bookingAmount: startsBooking ? parseNprAmount(bookingAmountRaw) : null,
                leaderIndex: startsBooking ? entries.length : leaderIndex,
            };
            entries.push(entry);

            const fail = (message: string) => {
                issue("ERROR", message);
                if (billNo) result.unreadableBillNos.push(billNo);
            };

            if (!billNo) {
                fail("Sales Bill No is blank");
                continue;
            }
            if (!partyRaw) {
                fail("PARTY (customer) is blank");
                continue;
            }

            const sales = parseImportDate(get("salesDate"));
            if (!sales.ad) {
                fail(`Sales Date "${get("salesDate")}" is missing or not a date`);
                continue;
            }
            let salesDateBS = sales.bs;
            if (!salesDateBS) {
                try {
                    salesDateBS = adToBs(new Date(sales.ad));
                } catch {
                    fail(`Sales Date "${get("salesDate")}" is outside the supported Nepali calendar range`);
                    continue;
                }
            }

            const billAmountRaw = get("billAmount");
            let salesAmount: number;
            if (billAmountRaw) salesAmount = parseNprAmount(billAmountRaw);
            else if (startsBooking) salesAmount = entry.bookingAmount ?? 0;
            else {
                fail("No sale amount: both Sale Amount and Segregate of Sales Amount are blank");
                continue;
            }
            if (salesAmount <= 0) {
                fail("Sale amount is zero or negative");
                continue;
            }

            const exemptAmount = parseNprAmount(get("exempt"));
            if (exemptAmount > salesAmount + 0.005) {
                fail(`Exempt (${fmt(exemptAmount)}) is more than the bill amount (${fmt(salesAmount)})`);
                continue;
            }
            const { taxableAmount, vatAmount } = calculateTax(salesAmount, exemptAmount);
            const sheetVat = get("outputVat");
            if (sheetVat && Math.abs(parseNprAmount(sheetVat) - vatAmount) > 1) {
                issue(
                    "WARNING",
                    `Output VAT in the sheet (${fmt(parseNprAmount(sheetVat))}) differs from the calculated ${fmt(vatAmount)}`
                );
            }

            const purchaseAD = parseImportDate(get("purchaseDate"));
            const purchaseBS = parseImportDate(get("purchaseDateBS"));
            const purchaseDate = purchaseAD.ad || purchaseBS.ad || null;
            const purchaseDateBS = purchaseBS.bs || purchaseAD.bs || null;
            const purchaseAmount = parseNprAmount(get("purchaseAmount"));
            const inputVatAmount = parseNprAmount(get("inputVat"));
            if (inputVatAmount > purchaseAmount + 0.005) {
                issue("WARNING", `Input VAT (${fmt(inputVatAmount)}) is more than the purchase amount`);
            }

            const travel = parseImportDate(get("travelDate"));
            if (!get("travelDate")) issue("WARNING", "Travel Date is blank");
            else if (!travel.ad) issue("WARNING", `Travel Date "${get("travelDate")}" is not a date`);
            else if (travel.ad < sales.ad) issue("WARNING", "Travel date is before the sales date");
            if (purchaseDate && sales.ad < purchaseDate) issue("WARNING", "Sales date is before the purchase date");

            const pax = get("passengerNames");
            if (!pax) issue("WARNING", "Pax Name is blank");
            const sector = get("sector").toUpperCase();
            if (!sector) issue("WARNING", "Sector is blank");

            const month = bsMonth(salesDateBS);
            if (tabMonth && month && month !== tabMonth) {
                issue("WARNING", `Sales date ${salesDateBS} is not in this tab's month`);
            }

            const remarks = [get("remarks"), get("otherRemarks")].filter(Boolean).join(" | ") || null;

            entry.bill = {
                tab: tab.title,
                row: rowNo,
                salesBillNo: billNo,
                billSequence: /^\d+$/.test(billNo) ? parseInt(billNo, 10) : null,
                salesDate: sales.ad,
                salesDateBS,
                partyName: cleanName(partyRaw),
                passengerNames: parseClientName(pax),
                sector,
                travelDate: travel.ad || null,
                travelDateBS: travel.bs || null,
                purchaseInvoiceNo: get("purchaseInvoiceNo"),
                purchaseDate,
                purchaseDateBS,
                purchaseAmount: round2(purchaseAmount),
                purchasePartyName: cleanName(get("purchasePartyName")),
                inputVatAmount: round2(inputVatAmount),
                salesAmount: round2(salesAmount),
                exemptAmount: round2(exemptAmount),
                taxableAmount,
                vatAmount,
                remarks,
                purchaseBillDone: /^(true|yes|y|done|1|✓|✔)$/i.test(get("purchaseBillDone")),
                bookingLeaderBillNo: null,
            };
        }

        // Group rows into bookings: a row with a Sale Amount starts one, blank Sale Amount rows below join it.
        const groups = new Map<number, Entry[]>();
        entries.forEach((e) => {
            if (e.leaderIndex == null) return;
            const list = groups.get(e.leaderIndex) ?? [];
            list.push(e);
            groups.set(e.leaderIndex, list);
        });

        entries.forEach((e) => {
            if (e.bill && e.leaderIndex == null && e.bookingAmount == null) {
                result.issues.push({
                    level: "WARNING",
                    tab: tab.title,
                    row: e.bill.row,
                    billNo: e.bill.salesBillNo,
                    message: "Sale Amount is blank but there is no booking row above it in this tab",
                });
            }
        });

        for (const [leaderIdx, members] of groups) {
            const leader = entries[leaderIdx];
            const bills = members.map((m) => m.bill).filter((b): b is ParsedSheetBill => b != null);
            if (!leader.bill) continue;
            if (members.length > 1) {
                bills.forEach((b) => (b.bookingLeaderBillNo = leader.bill!.salesBillNo));
            }
            if (bills.length === members.length && leader.bookingAmount != null) {
                const total = round2(bills.reduce((s, b) => s + b.salesAmount, 0));
                if (Math.abs(total - leader.bookingAmount) > 1) {
                    result.issues.push({
                        level: "WARNING",
                        tab: tab.title,
                        row: leader.bill.row,
                        billNo: leader.bill.salesBillNo,
                        message:
                            members.length > 1
                                ? `Bills ${bills.map((b) => b.salesBillNo).join(", ")} add up to ${fmt(total)} but Sale Amount is ${fmt(leader.bookingAmount)}`
                                : `Sale Amount (${fmt(leader.bookingAmount)}) differs from Segregate of Sales Amount (${fmt(total)})`,
                    });
                }
            }
        }

        for (const e of entries) if (e.bill) result.bills.push(e.bill);
    }

    if (result.billTabs.length === 0) {
        result.issues.push({
            level: "ERROR",
            message:
                "No tab in the sheet has the expected header row (Sales Bill No, PARTY, Sales Date, Segregate of Sales Amount as per Bill)",
        });
    }
    return result;
}
