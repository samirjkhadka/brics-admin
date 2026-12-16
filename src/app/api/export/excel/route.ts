import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import * as XLSX from "xlsx";
import { Role } from "@prisma/client";
import { formatPassengerNames } from "@/lib/utils/parse-passengers";
import { Prisma } from "@prisma/client";
import { sumRefundTotals } from "@/lib/refunds/helpers";
import { requireApiRole } from "@/lib/security/api-auth";
import { sanitizeSpreadsheetRow } from "@/lib/security/sanitize-export-cell";
import { displayPaymentMethod } from "@/lib/utils/payment-status";
import { formatPurchasedFromLabel } from "@/lib/utils/purchase-party";

function parseDateParam(value: string | null): Date | undefined {
    if (!value) return undefined;
    const d = new Date(value);
    return isNaN(d.getTime()) ? undefined : d;
}

export async function GET(req: NextRequest) {
    const auth = await requireApiRole([Role.SUPERADMIN, Role.ADMIN]);
    if (!auth.ok) return auth.response;

    try {
        const params = req.nextUrl.searchParams;
        const excludeVoided = params.get("excludeVoided") !== "false";
        const filterType = params.get("filterType") || "ALL";
        const dateField = params.get("dateField") === "travel" ? "travel" : "sales";
        const search = params.get("search")?.trim().toLowerCase() || "";
        const startDate = parseDateParam(params.get("startDate"));
        const endDate = parseDateParam(params.get("endDate"));
        const billNoFrom = params.get("billNoFrom")?.trim().toLowerCase() || "";
        const billNoTo = params.get("billNoTo")?.trim().toLowerCase() || "";
        const selectedMonth = params.get("selectedMonth");
        const selectedYear = params.get("selectedYear");

        const matchesBillNoRange = (billNo: string) => {
            const normalized = billNo.trim().toLowerCase();
            // Numeric-aware so "2083-1000" sorts after "2083-999".
            const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
            if (!billNoFrom && !billNoTo) return true;
            if (billNoFrom && billNoTo) {
                return cmp(normalized, billNoFrom) >= 0 && cmp(normalized, billNoTo) <= 0;
            }
            if (billNoFrom) return cmp(normalized, billNoFrom) >= 0;
            return cmp(normalized, billNoTo) <= 0;
        };

        const where: Prisma.TransactionWhereInput = {};
        if (excludeVoided) where.isVoided = false;

        const transactions = await db.transaction.findMany({
            where,
            orderBy: [{ billSequence: "desc" }, { salesBillNo: "desc" }],
            include: { refunds: true },
        });

        const paymentStatus = params.get("paymentStatus") || "";
        const sector = params.get("sector")?.trim().toLowerCase() || "";
        const purchaseFrom = params.get("purchaseFrom")?.trim().toLowerCase() || "";
        const party = params.get("party")?.trim().toLowerCase() || "";

        const filtered = transactions.filter((tx) => {
            if (paymentStatus && tx.paymentStatus !== paymentStatus) return false;
            if (sector && tx.sector.toLowerCase() !== sector) return false;
            if (purchaseFrom && (tx.purchasePartyName || "").toLowerCase() !== purchaseFrom) {
                return false;
            }
            if (party && (tx.partyName || "").toLowerCase() !== party) return false;

            if (search) {
                const haystack = [
                    tx.passengerNames,
                    tx.partyName,
                    tx.salesBillNo,
                    tx.purchaseInvoiceNo,
                    tx.sector,
                ]
                    .join(" ")
                    .toLowerCase();
                if (!haystack.includes(search)) return false;
            }

            if (filterType === "ALL") return true;

            const raw = dateField === "sales" ? tx.salesDate : tx.travelDate;
            if (!raw) {
                if (filterType === "CUSTOM") {
                    const hasDateFilter = Boolean(startDate || endDate);
                    const hasBillFilter = Boolean(billNoFrom || billNoTo);
                    if (!hasDateFilter && !hasBillFilter) return true;
                    if (hasDateFilter) return false;
                    return matchesBillNoRange(tx.salesBillNo);
                }
                return false;
            }

            const txDate = new Date(raw);

            if (filterType === "MONTH" && selectedMonth != null && selectedYear) {
                return (
                    txDate.getMonth().toString() === selectedMonth &&
                    txDate.getFullYear().toString() === selectedYear
                );
            }

            if (filterType === "YEAR" && selectedYear) {
                return txDate.getFullYear().toString() === selectedYear;
            }

            if (filterType === "CUSTOM") {
                const hasDateFilter = Boolean(startDate || endDate);
                const hasBillFilter = Boolean(billNoFrom || billNoTo);
                if (!hasDateFilter && !hasBillFilter) return true;
                if (!raw && hasDateFilter) return false;

                const dateOk = !hasDateFilter || (() => {
                    const start = startDate || new Date(0);
                    const end = endDate || new Date();
                    start.setHours(0, 0, 0, 0);
                    end.setHours(23, 59, 59, 999);
                    return txDate >= start && txDate <= end;
                })();
                const billOk = !hasBillFilter || matchesBillNoRange(tx.salesBillNo);
                return dateOk && billOk;
            }

            return true;
        });

        const sorted = [...filtered].sort((a, b) => {
            const seqA = a.billSequence ?? -1;
            const seqB = b.billSequence ?? -1;
            if (seqB !== seqA) return seqB - seqA;
            return b.salesBillNo.localeCompare(a.salesBillNo);
        });

        const data = sorted.map((tx) => {
            const refundTotals = sumRefundTotals(tx.refunds);
            const netProfit = Number(tx.salesAmount) - Number(tx.purchaseAmount);
            return sanitizeSpreadsheetRow({
            "S.N.": tx.billSequence ?? "",
            "Sales Bill No": tx.salesBillNo,
            "Purchase Invoice No": tx.purchaseInvoiceNo,
            "Purchase Bill Date (AD)": tx.purchaseDate?.toISOString().split("T")[0] || "",
            "Purchase Bill Date (BS)": tx.purchaseDateBS || "",
            "Travel Date": tx.travelDate?.toISOString().split("T")[0] || "",
            "Sales Date": tx.salesDate.toISOString().split("T")[0],
            "Sales Date (BS)": tx.salesDateBS,
            "Client Name": formatPassengerNames(tx.passengerNames),
            PARTY: tx.partyName,
            Sector: tx.sector,
            "Purchase Amount": Number(tx.purchaseAmount),
            "Sale Amount": Number(tx.salesAmount),
            Exempt: Number(tx.exemptAmount),
            Taxable: Number(tx.taxableAmount),
            "Output VAT": Number(tx.vatAmount),
            "Net Profit": netProfit,
            "Segregate of Sales Amount as per Bill": Number(tx.salesAmount),
            "Payment Status": tx.paymentStatus,
            "Amount Received": Number(tx.amountReceived),
            "Recieved On":
                displayPaymentMethod(tx.receivedStatus, tx.paymentStatus) || "",
            "Received Date": tx.receivedDate?.toISOString().split("T")[0] || "",
            "Receipt No": tx.receiptNo || "",
            Remarks: tx.remarks || "",
            "Other Remarks": "",
            "Purchased From": formatPurchasedFromLabel({
                purchasePartyName: tx.purchasePartyName,
                purchaseInvoiceNo: tx.purchaseInvoiceNo,
                purchaseAmount: Number(tx.purchaseAmount),
            }),
            "Cheque No": tx.chequeNo || "",
            "Party VAT No": tx.partyVatNo || "",
            "Contact No": tx.contactNo || "",
            "H.S. Code": tx.hsCode || "",
            "Is Voided": tx.isVoided ? "Yes" : "No",
            "Void Reason": tx.voidReason || "",
            "Refund Status": tx.refundStatus,
            "Customer Refunded": refundTotals.customerRefund,
            "Cash Refunded": refundTotals.customerCash,
            "Supplier Credit": refundTotals.supplierCredit,
        });
        });

        const worksheet = XLSX.utils.json_to_sheet(data);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, "Transactions");

        const buf = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
        const filename =
            filterType !== "ALL" || search || paymentStatus || sector || purchaseFrom || party
                ? "BRICS_Transactions_Filtered.xlsx"
                : "BRICS_Transactions.xlsx";

        return new NextResponse(buf, {
            headers: {
                "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "Content-Disposition": `attachment; filename=${filename}`,
            },
        });
    } catch (error: unknown) {
        console.error("Excel Export Error:", error);
        return NextResponse.json({ error: "Failed to generate Excel report" }, { status: 500 });
    }
}
