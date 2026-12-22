import { PaymentMethod } from "@prisma/client";
import { adToBs, bsStringToAd, formatAdDateLocal } from "@/lib/utils/nepali-calendar.client";
import { transactionSchema } from "@/lib/validations/transaction";
import {
    createImportDateParser,
    isEmptyOrDash,
    parseClientName,
    parseNprAmount,
} from "./cells";

export { isEmptyOrDash, parseClientName, parseNprAmount };

/** Browser-side date parser (the bulk upload runs in the browser). */
export const parseImportDate = createImportDateParser({ adToBs, bsStringToAd, formatAdDateLocal });

export type RawImportRow = Record<string, unknown>;

export type ImportRowError = {
    row: number;
    message: string;
};

const HEADER_MAP: Record<string, string> = {
    // Current BRICS Google Sheet headers
    "purchase bill date (bs)": "purchaseDateBS",
    "purchase bill date (ad)": "purchaseDate",
    "pax name": "passengerNames",
    // Legacy BRICS spreadsheet headers
    "bill date (bs)": "purchaseDateBS",
    "bill date (ad)": "purchaseDate",
    "travel date": "travelDate",
    "purchase invoice no": "purchaseInvoiceNo",
    "purchase amount": "purchaseAmount",
    "sales date": "salesDate",
    "sales bill no": "salesBillNo",
    "client name": "passengerNames",
    party: "partyName",
    sector: "sector",
    "sale amount": "salesAmount",
    "segregate of sales amount as per bill": "salesAmountSegregate",
    exempt: "exemptAmount",
    taxable: "taxableAmount",
    "output vat": "outputVat",
    "recieved on": "receivedStatus",
    "received on": "receivedStatus",
    "received date": "receivedDate",
    "receipt no": "receiptNo",
    remarks: "remarks",
    "other remarks": "otherRemarks",
    "purchased from": "purchasePartyName",
    // Extended / alternate template headers
    "party name": "partyName",
    "sales date (ad)": "salesDate",
    "sales date (bs)": "salesDateBS",
    "purchase date (ad)": "purchaseDate",
    "purchase date (bs)": "purchaseDateBS",
    "travel date (ad)": "travelDate",
    "sales amount": "salesAmount",
    "exempt amt": "exemptAmount",
    "payment via": "receivedStatus",
    "cheque no": "chequeNo",
    "receipt date (ad)": "receivedDate",
    "party vat no": "partyVatNo",
    "contact no": "contactNo",
    "h.s. code": "hsCode",
    "passenger names": "passengerNames",
    "no of passengers": "noOfPassengers",
};

function normalizeHeader(h: string): string {
    return h.trim().toLowerCase();
}

function parsePaymentMethod(value: unknown): PaymentMethod {
    const v = String(value || "BANK").toUpperCase().trim();
    if (v in PaymentMethod) return v as PaymentMethod;
    return PaymentMethod.BANK;
}

export function mapRawRow(raw: RawImportRow, rowIndex: number): Record<string, unknown> {
    const mapped: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(raw)) {
        const field = HEADER_MAP[normalizeHeader(key)];
        if (field) mapped[field] = value;
    }

    const purchaseDateParsed = parseImportDate(mapped.purchaseDate);
    const purchaseDate = purchaseDateParsed.ad || null;

    let purchaseDateBS = String(mapped.purchaseDateBS || "").trim();
    if (isEmptyOrDash(purchaseDateBS)) purchaseDateBS = "";
    if (!purchaseDateBS && purchaseDateParsed.bs) purchaseDateBS = purchaseDateParsed.bs;
    if (!purchaseDateBS && purchaseDate) {
        try {
            purchaseDateBS = adToBs(new Date(purchaseDate));
        } catch {
            purchaseDateBS = "";
        }
    }

    const salesDateParsed = parseImportDate(mapped.salesDate);
    const salesDate = salesDateParsed.ad;

    let salesDateBS = String(mapped.salesDateBS || "").trim();
    if (!salesDateBS && salesDateParsed.bs) salesDateBS = salesDateParsed.bs;
    if (salesDate && !salesDateBS) {
        try {
            salesDateBS = adToBs(new Date(salesDate));
        } catch {
            salesDateBS = "";
        }
    }

    const travelDateParsed = parseImportDate(mapped.travelDate);
    const travelDate = travelDateParsed.ad || null;
    const receivedDateParsed = parseImportDate(mapped.receivedDate);
    const receivedDate = receivedDateParsed.ad || null;

    // "Segregate of Sales Amount as per Bill" is this bill's amount; "Sale Amount" is the
    // whole booking's total and is only on a booking's first row. Prefer the bill amount.
    let salesAmount = parseNprAmount(mapped.salesAmountSegregate);
    if (salesAmount === 0) {
        salesAmount = parseNprAmount(mapped.salesAmount);
    }

    const remarksParts = [
        String(mapped.remarks || "").trim(),
        String(mapped.otherRemarks || "").trim(),
    ].filter(Boolean);

    return {
        rowIndex,
        passengerNames: parseClientName(mapped.passengerNames),
        partyName: String(mapped.partyName || "").trim(),
        purchasePartyName: String(mapped.purchasePartyName || "").trim() || "Unspecified",
        sector: String(mapped.sector || "").trim(),
        salesBillNo: String(mapped.salesBillNo || "").trim(),
        salesDate,
        salesDateBS,
        purchaseInvoiceNo: String(mapped.purchaseInvoiceNo || "").trim(),
        purchaseDate,
        purchaseDateBS: purchaseDateBS || null,
        purchaseAmount: parseNprAmount(mapped.purchaseAmount),
        salesAmount,
        exemptAmount: parseNprAmount(mapped.exemptAmount),
        receivedStatus: parsePaymentMethod(mapped.receivedStatus),
        receivedDate,
        receiptNo: String(mapped.receiptNo || "").trim() || null,
        chequeNo: String(mapped.chequeNo || "").trim() || null,
        remarks: remarksParts.length > 0 ? remarksParts.join(" | ") : null,
        travelDate,
        partyVatNo: String(mapped.partyVatNo || "").trim() || null,
        contactNo: String(mapped.contactNo || "").trim() || null,
        hsCode: String(mapped.hsCode || "").trim() || null,
    };
}

export function isSkippableRow(mapped: Record<string, unknown>): boolean {
    if (isEmptyOrDash(mapped.salesBillNo)) return true;
    if (isEmptyOrDash(mapped.partyName)) return true;
    if (isEmptyOrDash(mapped.sector)) return true;
    const sales = Number(mapped.salesAmount) || 0;
    const purchase = Number(mapped.purchaseAmount) || 0;
    if (sales === 0 && purchase === 0) return true;
    return false;
}

export function parseAndValidateRows(rawRows: RawImportRow[]) {
    const validRows: Record<string, unknown>[] = [];
    const validRowNumbers: number[] = [];
    const errors: ImportRowError[] = [];

    rawRows.forEach((raw, index) => {
        const rowNum = index + 2;
        const hasData = Object.values(raw).some((v) => !isEmptyOrDash(v));
        if (!hasData) return;

        const mapped = mapRawRow(raw, rowNum);

        if (isSkippableRow(mapped)) return;

        const parsed = transactionSchema.safeParse(mapped);

        if (!parsed.success) {
            errors.push({
                row: rowNum,
                message: parsed.error.issues[0]?.message || "Invalid row data",
            });
        } else {
            validRows.push(parsed.data);
            validRowNumbers.push(rowNum);
        }
    });

    return { validRows, validRowNumbers, errors };
}
