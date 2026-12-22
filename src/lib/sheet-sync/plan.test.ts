import { describe, expect, it } from "vitest";
import { BillSource, BillingMode, FiscalYearStatus, PartnerType } from "@prisma/client";
import { parseSheet, type ParsedSheet, type ParsedSheetBill } from "./parse";
import { bookingGroupIdFor, planSync, UNKNOWN_SUPPLIER, type ExistingBill } from "./plan";

const FY_OPEN = {
    id: "fy84",
    label: "2083/84",
    status: FiscalYearStatus.OPEN,
    startDateAD: new Date("2026-07-17T00:00:00Z"),
    endDateAD: new Date("2027-07-16T23:59:59Z"),
};
const FY_CLOSED = {
    id: "fy83",
    label: "2082/83",
    status: FiscalYearStatus.CLOSED,
    startDateAD: new Date("2025-07-17T00:00:00Z"),
    endDateAD: new Date("2026-07-16T23:59:59Z"),
};

let rowCounter = 2;
function bill(no: string, over: Partial<ParsedSheetBill> = {}): ParsedSheetBill {
    return {
        tab: "Shrawan",
        row: rowCounter++,
        salesBillNo: no,
        billSequence: parseInt(no, 10),
        salesDate: "2026-07-19",
        salesDateBS: "2083-04-03",
        partyName: "SUJAN BASNET",
        passengerNames: '[{"name":"A","ticketNo":""}]',
        sector: "KTM-DOH",
        travelDate: "2026-07-21",
        travelDateBS: null,
        purchaseInvoiceNo: "SUM1",
        purchaseDate: "2026-07-17",
        purchaseDateBS: "2083-04-01",
        purchaseAmount: 1000,
        purchasePartyName: "",
        inputVatAmount: 0,
        salesAmount: 1200,
        exemptAmount: 0,
        taxableAmount: 1061.95,
        vatAmount: 138.05,
        remarks: null,
        purchaseBillDone: false,
        bookingLeaderBillNo: null,
        ...over,
    };
}

function parsed(bills: ParsedSheetBill[], extra: Partial<ParsedSheet> = {}): ParsedSheet {
    return { bills, issues: [], billTabs: ["Shrawan"], ignoredTabs: [], rowsRead: bills.length, unreadableBillNos: [], ...extra };
}

const identity = (_t: PartnerType, raw: string) => raw;

function run(bills: ParsedSheetBill[], existing: ExistingBill[] = [], extra: Partial<ParsedSheet> = {}) {
    return planSync({ parsed: parsed(bills, extra), fiscalYears: [FY_OPEN, FY_CLOSED], existing, resolveName: identity });
}

function synced(no: string, hash: string, over: Partial<ExistingBill> = {}): ExistingBill {
    return {
        id: `tx-${no}`,
        fiscalYearId: "fy84",
        salesBillNo: no,
        source: BillSource.SHEET,
        sheetRowHash: hash,
        sheetTab: "Shrawan",
        sheetRow: 2,
        removedFromSheet: false,
        ...over,
    };
}

describe("planSync", () => {
    it("creates new bills in the right fiscal year with an unknown supplier placeholder", () => {
        const plan = run([bill("001")]);
        expect(plan.creates).toHaveLength(1);
        expect(plan.creates[0]).toMatchObject({ fiscalYearId: "fy84", purchasePartyName: UNKNOWN_SUPPLIER, billingMode: BillingMode.SINGLE });
        expect(plan.sheetTotal).toBe(1200);
    });

    it("leaves unchanged bills alone and updates edited ones", () => {
        const first = run([bill("001", { row: 2 }), bill("002", { row: 3 })]);
        const [a, b] = first.creates;
        const plan = run([{ ...a, row: 2, purchasePartyName: "" }, { ...b, row: 3, salesAmount: 1500, purchasePartyName: "" }], [
            synced("001", a.hash, { sheetRow: 2 }),
            synced("002", b.hash, { sheetRow: 3 }),
        ]);
        expect(plan.unchanged).toBe(1);
        expect(plan.updates.map((u) => u.id)).toEqual(["tx-002"]);
        expect(plan.moves).toEqual([]);
    });

    it("records a moved row without rewriting the bill", () => {
        const [a] = run([bill("001", { row: 2 })]).creates;
        const plan = run([{ ...a, row: 9, purchasePartyName: "" }], [synced("001", a.hash, { sheetRow: 2 })]);
        expect(plan.updates).toEqual([]);
        expect(plan.moves).toEqual([{ id: "tx-001", tab: "Shrawan", row: 9 }]);
    });

    it("links split booking bills with a stable group id", () => {
        const plan = run([bill("002", { bookingLeaderBillNo: "002" }), bill("003", { bookingLeaderBillNo: "002" })]);
        expect(plan.creates.map((c) => c.bookingGroupId)).toEqual([bookingGroupIdFor("fy84", "002"), bookingGroupIdFor("fy84", "002")]);
        expect(plan.creates.every((c) => c.billingMode === BillingMode.SPLIT)).toBe(true);
    });

    it("uses resolved partner names", () => {
        const plan = planSync({
            parsed: parsed([bill("001", { partyName: "sujan basnet", purchasePartyName: "sumitra" })]),
            fiscalYears: [FY_OPEN],
            existing: [],
            resolveName: (t, raw) => (t === PartnerType.CUSTOMER ? "SUJAN BASNET" : `${raw.toUpperCase()} TRAVELS`),
        });
        expect(plan.creates[0]).toMatchObject({ partyName: "SUJAN BASNET", purchasePartyName: "SUMITRA TRAVELS" });
    });

    it("does not treat a row as changed when only the partner it resolves to changed", () => {
        const before = planSync({ parsed: parsed([bill("020", { partyName: "Sujan B" })]), fiscalYears: [FY_CLOSED, FY_OPEN], existing: [], resolveName: identity });
        const [a] = before.creates;
        const after = planSync({
            parsed: parsed([{ ...a, partyName: "Sujan B", purchasePartyName: "" }]),
            fiscalYears: [FY_OPEN],
            existing: [synced("020", a.hash, { sheetRow: a.row })],
            resolveName: () => "SUJAN BASNET",
        });
        expect(after.unchanged).toBe(1);
        expect(after.updates).toEqual([]);
    });

    it("rejects duplicates within a year and bill numbers taken by app-entered bills", () => {
        const plan = run([bill("001"), bill("001"), bill("005")], [synced("005", "x", { source: BillSource.APP })]);
        expect(plan.creates.map((c) => c.salesBillNo)).toEqual(["001"]);
        expect(plan.issues.map((i) => [i.billNo, i.message.slice(0, 20)])).toEqual([
            ["001", "Bill 001 appears mor"],
            ["005", "Bill number 005 is a"],
        ]);
    });

    it("does not change closed years and reports bills with no year", () => {
        const plan = run([bill("010", { salesDate: "2026-01-10" }), bill("011", { salesDate: "2019-01-01" })]);
        expect(plan.creates).toEqual([]);
        expect(plan.issues.map((i) => i.message)).toEqual([
            "2082/83 is closed, so changes to this bill in the sheet are not applied",
            "No financial year in the app covers the sales date 2019-01-01",
        ]);
    });

    it("marks bills missing from the sheet as removed, except unreadable ones", () => {
        const [a] = run([bill("001")]).creates;
        const existing = [synced("001", a.hash), synced("002", "h2"), synced("003", "h3"), synced("009", "h9", { fiscalYearId: "fy83" })];
        const plan = run([{ ...a, purchasePartyName: "" }], existing, { unreadableBillNos: ["003"] });
        expect(plan.removals).toEqual([{ id: "tx-002", salesBillNo: "002" }]);
    });

    it("restores a bill that comes back to the sheet", () => {
        const [a] = run([bill("001")]).creates;
        const plan = run([{ ...a, purchasePartyName: "" }], [synced("001", a.hash, { removedFromSheet: true })]);
        expect(plan.updates).toEqual([{ id: "tx-001", bill: a, restore: true }]);
    });

    it("holds back a mass removal and explains why", () => {
        const existing = Array.from({ length: 10 }, (_, i) => synced(String(i + 1).padStart(3, "0"), "h"));
        const plan = run([], existing);
        expect(plan.removals).toEqual([]);
        expect(plan.issues[0]).toMatchObject({ level: "ERROR", message: expect.stringContaining("10 of 10 bills are missing") });
    });

    it("removes nothing when no bill tab was found", () => {
        const plan = run([], [synced("001", "h")], { billTabs: [] });
        expect(plan.removals).toEqual([]);
    });

    it("works end to end with parsed sheet rows", () => {
        const sheet = parseSheet([
            {
                title: "Shrawan",
                values: [
                    ["Sales Date", "Sales Bill No", "PARTY", "Sale Amount", "Segregate of Sales Amount as per Bill"],
                    ["2026-07-19", "002", "SUJAN BASNET", "Rs 475,000.00", "Rs 151,625.00"],
                    ["2026-07-19", "003", "SUJAN BASNET", "", "Rs 323,375.00"],
                ],
            },
        ]);
        const plan = planSync({ parsed: sheet, fiscalYears: [FY_OPEN], existing: [], resolveName: identity });
        expect(plan.creates.map((c) => [c.salesBillNo, c.salesAmount, c.bookingGroupId])).toEqual([
            ["002", 151625, "sheet:fy84:002"],
            ["003", 323375, "sheet:fy84:002"],
        ]);
        expect(plan.sheetTotal).toBe(475000);
    });
});
