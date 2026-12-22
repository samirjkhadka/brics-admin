import { describe, expect, it } from "vitest";
import { detectTabMonth, parseSheet } from "./parse";

/** Header row exactly as in the owner's sheet, including blank and trailing columns. */
const HEADER = [
    "Purchase Bill Date (BS)", "Purchase Bill Date (AD)", "Purchase Invoice No", "Purchase Amount",
    "Sales Date", "Sales Bill No", "Pax Name", "PARTY", "Sector", "Travel Date", "Sale Amount",
    "Segregate of Sales Amount as per Bill", "Exempt", "Taxable", "Output VAT", "Receipt No",
    "Recieved Amount", "Recieved On", "Received Date", "Remarks", "Other Remarks",
    "PURCHASE BILL DONE", "", "GROSS MARGIN", "NET MARGIN", "", "",
];

/** The four sample rows the owner pasted (Shrawan 2083). */
const ROWS = [
    ["2083-04-01", "2026-07-17", "SUM000028", "Rs 113,851.00", "2026-07-19", "001", "SOM BAHADUR THAPA MAGAR", "SUJAN BASNET", "KTM-DOH-LCA", "2026-07-21", "Rs 115,000.00", "Rs 115,000.00", "Rs 6,301.08", "Rs 96,193.73", "Rs 12,505.19", "", "", "", "", "", "", "TRUE", "", "Rs 1,149.00", "Rs 999.63"],
    ["2083-04-01", "2026-07-17", "SUM000035", "Rs 130,635.00", "2026-07-19", "002", "MAMATA THAPA MAGAR * 5", "SUJAN BASNET", "KTM-BOM", "2026-07-26", "Rs 475,000.00", "Rs 151,625.00", "Rs 2,464.90", "Rs 132,000.09", "Rs 17,160.01", "006,011", "", "", "", "", "", "TRUE", "", "Rs 20,990.00", "Rs 18,261.30"],
    ["2083-04-01", "2026-07-17", "SUM000036", "Rs 323,375.00", "2026-07-19", "003", "MAMATA THAPA MAGAR * 5", "SUJAN BASNET", "BOM-BAH-LCA", "2026-07-26", "", "Rs 323,375.00", "Rs 323,375.00", "Rs 0.00", "Rs 0.00", "", "", "", "", "", "", "TRUE", "", "Rs 0.00", "Rs 0.00"],
    ["2083-04-03", "2026-07-19", "SUM000089", "Rs 143,500.00", "2026-07-20", "004", "CHAN/MAN CHING", "WALDO DYNASTY ENTERTAINMENT", "KTM-HKG", "2026-07-19", "Rs 200,000.00", "Rs 200,000.00", "Rs 0.00", "Rs 176,991.15", "Rs 23,008.85", "008", "", "", "", "", "", "TRUE", "", "Rs 56,500.00", "Rs 49,155.00"],
];

const sample = (rows = ROWS, title = "Shrawan") => parseSheet([{ title, values: [HEADER, ...rows] }]);

describe("parseSheet with the owner's sample rows", () => {
    const result = sample();

    it("reads every bill", () => {
        expect(result.billTabs).toEqual(["Shrawan"]);
        expect(result.bills.map((b) => b.salesBillNo)).toEqual(["001", "002", "003", "004"]);
        expect(result.rowsRead).toBe(4);
    });

    it("uses the per-bill amount and the app's own VAT calculation", () => {
        const [b1, b2, b3] = result.bills;
        expect(b1).toMatchObject({ salesAmount: 115000, exemptAmount: 6301.08, taxableAmount: 96193.73, vatAmount: 12505.19 });
        expect(b2).toMatchObject({ salesAmount: 151625, taxableAmount: 132000.09, vatAmount: 17160.01 });
        expect(b3).toMatchObject({ salesAmount: 323375, exemptAmount: 323375, vatAmount: 0 });
    });

    it("groups a split booking under its first bill", () => {
        const byNo = Object.fromEntries(result.bills.map((b) => [b.salesBillNo, b]));
        expect(byNo["001"].bookingLeaderBillNo).toBeNull();
        expect(byNo["002"].bookingLeaderBillNo).toBe("002");
        expect(byNo["003"].bookingLeaderBillNo).toBe("002");
        expect(byNo["004"].bookingLeaderBillNo).toBeNull();
    });

    it("reads dates, passengers, purchase details and sheet position", () => {
        const b = result.bills[1];
        expect(b).toMatchObject({
            tab: "Shrawan",
            row: 3,
            billSequence: 2,
            salesDate: "2026-07-19",
            purchaseDate: "2026-07-17",
            purchaseDateBS: "2083-04-01",
            purchaseInvoiceNo: "SUM000035",
            purchaseAmount: 130635,
            purchasePartyName: "",
            purchaseBillDone: true,
            sector: "KTM-BOM",
            partyName: "SUJAN BASNET",
        });
        expect(b.salesDateBS).toMatch(/^2083-04-/);
        expect(JSON.parse(b.passengerNames)).toHaveLength(5);
    });

    it("has no errors, and flags bill 004's travel date before its sales date", () => {
        expect(result.issues.filter((i) => i.level === "ERROR")).toEqual([]);
        expect(result.issues).toEqual([
            expect.objectContaining({ level: "WARNING", billNo: "004", message: "Travel date is before the sales date" }),
        ]);
    });
});

describe("parseSheet rules", () => {
    it("reads the new Purchased From and Input VAT columns", () => {
        const header = [...HEADER, "Purchased From", "Input VAT"];
        const row = [...ROWS[0], "", "", "Sumitra Travels", "Rs 1,500.00"];
        const [bill] = parseSheet([{ title: "Shrawan", values: [header, row] }]).bills;
        expect(bill.purchasePartyName).toBe("Sumitra Travels");
        expect(bill.inputVatAmount).toBe(1500);
    });

    it("ignores tabs without the bill header and totals rows", () => {
        const totals = ["", "", "", "Rs 711,361.00", "", "", "", "", "", "", "Rs 790,000.00"];
        const result = parseSheet([
            { title: "Notes", values: [["Anything"], ["else"]] },
            { title: "Shrawan", values: [["BRICS sales 2083/84"], HEADER, ROWS[0], totals, []] },
        ]);
        expect(result.ignoredTabs).toEqual(["Notes"]);
        expect(result.bills).toHaveLength(1);
        expect(result.bills[0].row).toBe(3);
        expect(result.issues).toEqual([]);
    });

    it("reports unreadable rows as errors and remembers their bill numbers", () => {
        const badDate = [...ROWS[0]];
        badDate[4] = "someday";
        const noAmount = [...ROWS[3]];
        noAmount[10] = "";
        noAmount[11] = "";
        const result = sample([badDate, noAmount]);
        expect(result.bills).toEqual([]);
        expect(result.issues.filter((i) => i.level === "ERROR").map((i) => i.billNo)).toEqual(["001", "004"]);
        expect(result.unreadableBillNos).toEqual(["001", "004"]);
    });

    it("warns when a booking's bills do not add up to its Sale Amount", () => {
        const rows = [ROWS[1], [...ROWS[2]]];
        rows[1][11] = "Rs 300,000.00";
        rows[1][12] = "Rs 300,000.00";
        const result = sample(rows);
        expect(result.issues).toContainEqual(
            expect.objectContaining({ level: "WARNING", billNo: "002", message: expect.stringContaining("add up to") })
        );
    });

    it("warns when a VAT figure in the sheet differs from the calculation", () => {
        const row = [...ROWS[0]];
        row[14] = "Rs 12,000.00";
        expect(sample([row]).issues).toContainEqual(
            expect.objectContaining({ level: "WARNING", message: expect.stringContaining("Output VAT") })
        );
    });

    it("warns when a bill's date is outside the tab's month", () => {
        expect(sample(ROWS.slice(0, 1), "Bhadra 2083").issues).toContainEqual(
            expect.objectContaining({ message: expect.stringContaining("not in this tab's month") })
        );
    });

    it("errors when no tab has the expected headers", () => {
        const result = parseSheet([{ title: "Sheet1", values: [["a", "b"]] }]);
        expect(result.issues).toEqual([expect.objectContaining({ level: "ERROR" })]);
    });
});

describe("detectTabMonth", () => {
    it("recognises common spellings", () => {
        expect(detectTabMonth("Shrawan")).toBe(4);
        expect(detectTabMonth("SAUN 2083")).toBe(4);
        expect(detectTabMonth("Asoj-83")).toBe(6);
        expect(detectTabMonth("Summary")).toBeNull();
    });
});
