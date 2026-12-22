import { createHash } from "crypto";
import { BillSource, BillingMode, FiscalYearStatus, PartnerType } from "@prisma/client";
import { isDateInFiscalYear } from "@/lib/fiscal-year/nepal-fy";
import type { ParsedSheet, ParsedSheetBill, SyncIssueInput } from "./parse";

/** Supplier name used when the sheet has no "Purchased From" value. */
export const UNKNOWN_SUPPLIER = "Unspecified";

export type FiscalYearForSync = {
    id: string;
    label: string;
    status: FiscalYearStatus;
    startDateAD: Date;
    endDateAD: Date;
};

export type ExistingBill = {
    id: string;
    fiscalYearId: string;
    salesBillNo: string;
    source: BillSource;
    sheetRowHash: string | null;
    sheetTab: string | null;
    sheetRow: number | null;
    removedFromSheet: boolean;
};

export type PlannedBill = ParsedSheetBill & {
    fiscalYearId: string;
    bookingGroupId: string | null;
    billingMode: BillingMode;
    hash: string;
};

export type SyncPlan = {
    creates: PlannedBill[];
    updates: { id: string; bill: PlannedBill; restore: boolean }[];
    /** Unchanged bills whose row moved in the sheet. */
    moves: { id: string; tab: string; row: number }[];
    removals: { id: string; salesBillNo: string }[];
    unchanged: number;
    issues: SyncIssueInput[];
    /** Sum of the bill amounts read from the sheet for open fiscal years. */
    sheetTotal: number;
};

/** Removals above this share of a year's synced bills are held back as a likely mistake. */
const MAX_REMOVAL_SHARE = 0.25;
const MIN_REMOVALS_TO_CHECK = 5;

const HASHED_FIELDS = [
    "fiscalYearId", "salesBillNo", "billSequence", "salesDate", "salesDateBS", "partyName",
    "passengerNames", "sector", "travelDate", "travelDateBS", "purchaseInvoiceNo", "purchaseDate",
    "purchaseDateBS", "purchaseAmount", "purchasePartyName", "inputVatAmount", "salesAmount",
    "exemptAmount", "taxableAmount", "vatAmount", "remarks", "purchaseBillDone", "bookingGroupId",
    "billingMode",
] as const;

export function hashBill(bill: Omit<PlannedBill, "hash">): string {
    const values = HASHED_FIELDS.map((f) => bill[f] ?? null);
    return createHash("sha1").update(JSON.stringify(values)).digest("hex");
}

export function bookingGroupIdFor(fiscalYearId: string, leaderBillNo: string): string {
    return `sheet:${fiscalYearId}:${leaderBillNo}`;
}

export function planSync(params: {
    parsed: ParsedSheet;
    fiscalYears: FiscalYearForSync[];
    existing: ExistingBill[];
    resolveName: (type: PartnerType, raw: string) => string;
}): SyncPlan {
    const { parsed, fiscalYears, existing, resolveName } = params;
    const plan: SyncPlan = {
        creates: [],
        updates: [],
        moves: [],
        removals: [],
        unchanged: 0,
        issues: [...parsed.issues],
        sheetTotal: 0,
    };

    const key = (fyId: string, billNo: string) => `${fyId}|${billNo}`;
    const existingByKey = new Map(existing.map((e) => [key(e.fiscalYearId, e.salesBillNo), e]));
    const firstSeen = new Map<string, ParsedSheetBill>();
    const seen = new Set<string>();
    const fyById = new Map(fiscalYears.map((fy) => [fy.id, fy]));

    const error = (bill: ParsedSheetBill, message: string) =>
        plan.issues.push({ level: "ERROR", tab: bill.tab, row: bill.row, billNo: bill.salesBillNo, message });

    for (const bill of parsed.bills) {
        const salesDate = new Date(bill.salesDate);
        const fy = fiscalYears.find((f) => isDateInFiscalYear(salesDate, f.startDateAD, f.endDateAD));
        if (!fy) {
            error(bill, `No financial year in the app covers the sales date ${bill.salesDate}`);
            continue;
        }

        const k = key(fy.id, bill.salesBillNo);
        const earlier = firstSeen.get(k);
        if (earlier) {
            error(bill, `Bill ${bill.salesBillNo} appears more than once in ${fy.label} (also tab "${earlier.tab}" row ${earlier.row}); this row is ignored`);
            continue;
        }
        firstSeen.set(k, bill);
        seen.add(k);

        const supplierRaw = bill.purchasePartyName;
        const planned: Omit<PlannedBill, "hash"> = {
            ...bill,
            partyName: resolveName(PartnerType.CUSTOMER, bill.partyName),
            purchasePartyName: supplierRaw ? resolveName(PartnerType.SUPPLIER, supplierRaw) : UNKNOWN_SUPPLIER,
            fiscalYearId: fy.id,
            bookingGroupId: bill.bookingLeaderBillNo ? bookingGroupIdFor(fy.id, bill.bookingLeaderBillNo) : null,
            billingMode: bill.bookingLeaderBillNo ? BillingMode.SPLIT : BillingMode.SINGLE,
        };
        // Hash the names as typed in the sheet, not as resolved: merging two partners in the
        // app changes the resolved name, but the row itself has not changed.
        const full: PlannedBill = {
            ...planned,
            hash: hashBill({ ...planned, partyName: bill.partyName, purchasePartyName: supplierRaw }),
        };
        const current = existingByKey.get(k);

        if (current && current.source !== BillSource.SHEET) {
            error(bill, `Bill number ${bill.salesBillNo} is already used in ${fy.label} by a bill entered in the app; this row is not synced`);
            continue;
        }

        const changed = !current || current.removedFromSheet || current.sheetRowHash !== full.hash;
        if (fy.status !== FiscalYearStatus.OPEN) {
            if (changed) error(bill, `${fy.label} is closed, so changes to this bill in the sheet are not applied`);
            else plan.unchanged++;
            continue;
        }

        plan.sheetTotal += full.salesAmount;
        if (!current) plan.creates.push(full);
        else if (changed) plan.updates.push({ id: current.id, bill: full, restore: current.removedFromSheet });
        else {
            plan.unchanged++;
            if (current.sheetTab !== bill.tab || current.sheetRow !== bill.row) {
                plan.moves.push({ id: current.id, tab: bill.tab, row: bill.row });
            }
        }
    }

    if (parsed.billTabs.length === 0) return plan;

    const unreadable = new Set(parsed.unreadableBillNos);
    const candidates = existing.filter(
        (e) =>
            e.source === BillSource.SHEET &&
            !e.removedFromSheet &&
            fyById.get(e.fiscalYearId)?.status === FiscalYearStatus.OPEN &&
            !seen.has(key(e.fiscalYearId, e.salesBillNo)) &&
            !unreadable.has(e.salesBillNo)
    );
    const activeSheetBills = existing.filter(
        (e) => e.source === BillSource.SHEET && !e.removedFromSheet && fyById.get(e.fiscalYearId)?.status === FiscalYearStatus.OPEN
    ).length;

    if (candidates.length >= MIN_REMOVALS_TO_CHECK && candidates.length > activeSheetBills * MAX_REMOVAL_SHARE) {
        plan.issues.push({
            level: "ERROR",
            message: `${candidates.length} of ${activeSheetBills} bills are missing from the sheet. That looks like a renamed or deleted tab, so none were marked removed. Check the sheet, then sync again.`,
        });
    } else {
        plan.removals = candidates.map((c) => ({ id: c.id, salesBillNo: c.salesBillNo }));
    }

    plan.sheetTotal = Math.round(plan.sheetTotal * 100) / 100;
    return plan;
}
