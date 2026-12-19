import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import * as XLSX from "xlsx";
import {
    assertCronConfigured,
    cronMisconfiguredResponse,
    cronUnauthorizedResponse,
    verifyCronBearer,
} from "@/lib/security/cron-auth";
import { sanitizeSpreadsheetRow } from "@/lib/security/sanitize-export-cell";
import { publicErrorMessage } from "@/lib/security/sanitize-error";
import { isEmailConfigured, sendBackupEmail } from "@/lib/notifications/email";

/**
 * Off-server backup: builds a workbook of all business data and emails it.
 * Triggered nightly by the Netlify scheduled function in netlify/functions/nightly-backup.mts.
 * The server disk on Netlify is temporary, so nothing is written there.
 */

type Row = Record<string, unknown>;

/** Flatten Prisma values (Decimal, Date, JSON) into spreadsheet-safe cells. */
function toSheetRow(record: Row): Record<string, string | number> {
    const out: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(record)) {
        if (value == null) out[key] = "";
        else if (value instanceof Date) out[key] = value.toISOString();
        else if (typeof value === "number" || typeof value === "boolean") out[key] = value;
        else if (typeof value === "string") out[key] = value;
        else if (typeof value === "object" && "toNumber" in value && typeof value.toNumber === "function") {
            out[key] = value.toNumber();
        } else out[key] = JSON.stringify(value);
    }
    return sanitizeSpreadsheetRow(out);
}

export async function GET(req: NextRequest) {
    if (!assertCronConfigured()) {
        return cronMisconfiguredResponse();
    }
    if (!verifyCronBearer(req.headers.get("authorization"))) {
        return cronUnauthorizedResponse();
    }

    const to = (process.env.BACKUP_EMAIL || process.env.ADMIN_EMAIL)?.trim();
    if (!to || !isEmailConfigured()) {
        return NextResponse.json(
            { error: "Backup email not configured: set BACKUP_EMAIL (or ADMIN_EMAIL) and EMAIL_HOST/EMAIL_USER/EMAIL_PASS" },
            { status: 503 }
        );
    }

    try {
        const [
            fiscalYears,
            partners,
            balances,
            transactions,
            purchaseLegs,
            receipts,
            allocations,
            supplierPayments,
            refunds,
        ] = await Promise.all([
            db.financialYear.findMany({ orderBy: { startDateAD: "asc" } }),
            db.partner.findMany({ orderBy: { name: "asc" } }),
            db.partnerFiscalBalance.findMany(),
            db.transaction.findMany({ orderBy: [{ fiscalYearId: "asc" }, { billSequence: "asc" }] }),
            db.purchaseLeg.findMany({ orderBy: [{ transactionId: "asc" }, { legIndex: "asc" }] }),
            db.paymentReceipt.findMany({ orderBy: { receiptDateAD: "asc" } }),
            db.paymentReceiptAllocation.findMany(),
            db.supplierPayment.findMany({ orderBy: { paymentDateAD: "asc" } }),
            db.refund.findMany({ orderBy: { refundDateAD: "asc" } }),
        ]);

        const sheets: [string, Row[]][] = [
            ["Transactions", transactions],
            ["PurchaseLegs", purchaseLegs],
            ["Receipts", receipts],
            ["ReceiptAllocations", allocations],
            ["SupplierPayments", supplierPayments],
            ["Refunds", refunds],
            ["Partners", partners],
            ["OpeningBalances", balances],
            ["FiscalYears", fiscalYears],
        ];

        const workbook = XLSX.utils.book_new();
        for (const [name, rows] of sheets) {
            const worksheet = XLSX.utils.json_to_sheet(rows.map(toSheetRow));
            XLSX.utils.book_append_sheet(workbook, worksheet, name);
        }
        const buf = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;

        const stamp = new Date().toISOString().slice(0, 10);
        const filename = `BRICS_Backup_${stamp}.xlsx`;
        const counts = sheets.map(([name, rows]) => `${name}: ${rows.length}`).join("\n");

        await sendBackupEmail(to, filename, buf, counts);

        return NextResponse.json({
            success: true,
            sheets: Object.fromEntries(sheets.map(([name, rows]) => [name, rows.length])),
        });
    } catch (error: unknown) {
        console.error("Backup Error:", error);
        return NextResponse.json(
            { error: publicErrorMessage(error, "Backup failed") },
            { status: 500 }
        );
    }
}
