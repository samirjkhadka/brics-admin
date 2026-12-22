import "server-only";
import { randomUUID } from "crypto";
import {
    BillSource,
    FiscalYearStatus,
    PartnerType,
    PaymentMethod,
    PaymentStatus,
    Prisma,
    SyncStatus,
    SyncTrigger,
} from "@prisma/client";
import db from "@/lib/db";
import { toDecimal } from "@/lib/utils/decimal";
import { derivePaymentStatus } from "@/lib/utils/payment-status";
import { publicErrorMessage } from "@/lib/security/sanitize-error";
import { getSheetConfig, readSheetTabs, SheetConfigError } from "./google";
import { parseSheet, type SyncIssueInput } from "./parse";
import { planSync, UNKNOWN_SUPPLIER, type PlannedBill, type SyncPlan } from "./plan";
import { createNameResolver, findLookAlikePartners, nameKey } from "./names";

/** Void reason the sync uses; only bills voided with it are un-voided when their row returns. */
export const REMOVED_FROM_SHEET_REASON = "Removed from Google Sheet";

const STALE_RUN_MS = 10 * 60 * 1000;
export const SYNC_BUSY_MESSAGE = "A sync is already running. Try again in a minute.";

/** True while a sync is running; merges wait so they cannot interleave with one. */
export async function isSyncRunning(): Promise<boolean> {
    const running = await db.sheetSyncRun.findFirst({
        where: { status: SyncStatus.RUNNING, startedAt: { gt: new Date(Date.now() - STALE_RUN_MS) } },
        select: { id: true },
    });
    return Boolean(running);
}

export type SyncOutcome =
    | { ok: true; runId: string; created: number; updated: number; removed: number; restored: number; errors: number; warnings: number }
    | { ok: false; runId?: string; error: string };

const dateOrNull = (s: string | null) => (s ? new Date(s) : null);

/** Fields the sheet owns. Payment, refund and void fields belong to the app and are never touched here. */
function sheetFields(bill: PlannedBill, now: Date) {
    return {
        passengerNames: bill.passengerNames,
        partyName: bill.partyName,
        purchasePartyName: bill.purchasePartyName,
        sector: bill.sector,
        salesBillNo: bill.salesBillNo,
        billSequence: bill.billSequence,
        fiscalYearId: bill.fiscalYearId,
        salesDate: new Date(bill.salesDate),
        salesDateBS: bill.salesDateBS,
        purchaseInvoiceNo: bill.purchaseInvoiceNo,
        purchaseDate: dateOrNull(bill.purchaseDate),
        purchaseDateBS: bill.purchaseDateBS,
        purchaseAmount: toDecimal(bill.purchaseAmount),
        salesAmount: toDecimal(bill.salesAmount),
        exemptAmount: toDecimal(bill.exemptAmount),
        taxableAmount: toDecimal(bill.taxableAmount),
        vatAmount: toDecimal(bill.vatAmount),
        inputVatAmount: toDecimal(bill.inputVatAmount),
        travelDate: dateOrNull(bill.travelDate),
        remarks: bill.remarks,
        billingMode: bill.billingMode,
        bookingGroupId: bill.bookingGroupId,
        purchaseBillDone: bill.purchaseBillDone,
        source: BillSource.SHEET,
        sheetTab: bill.tab,
        sheetRow: bill.row,
        sheetRowHash: bill.hash,
        sheetSyncedAt: now,
    };
}

function legFields(bill: PlannedBill, transactionId: string) {
    return {
        transactionId,
        legIndex: 1,
        purchaseInvoiceNo: bill.purchaseInvoiceNo,
        purchasePartyName: bill.purchasePartyName,
        sector: bill.sector,
        purchaseDate: dateOrNull(bill.purchaseDate),
        purchaseDateBS: bill.purchaseDateBS,
        travelDate: dateOrNull(bill.travelDate),
        travelDateBS: bill.travelDateBS,
        purchaseAmount: toDecimal(bill.purchaseAmount),
        lineSalesAmount: toDecimal(bill.salesAmount),
        exemptAmount: toDecimal(bill.exemptAmount),
    };
}

async function ensurePartners(plan: SyncPlan) {
    const bills = [...plan.creates, ...plan.updates.map((u) => u.bill)];
    const wanted = new Map<string, { name: string; type: PartnerType }>();
    for (const b of bills) {
        wanted.set(`${PartnerType.CUSTOMER}|${b.partyName}`, { name: b.partyName, type: PartnerType.CUSTOMER });
        if (b.purchasePartyName !== UNKNOWN_SUPPLIER) {
            wanted.set(`${PartnerType.SUPPLIER}|${b.purchasePartyName}`, { name: b.purchasePartyName, type: PartnerType.SUPPLIER });
        }
    }
    if (wanted.size === 0) return;
    // Re-read aliases just before writing: a name merged away since the sync started
    // must not be created again as a separate partner.
    const aliases = await db.partnerAlias.findMany({ select: { type: true, aliasKey: true } });
    const aliased = new Set(aliases.map((a) => `${a.type}|${a.aliasKey}`));
    const data = [...wanted.values()]
        .filter((p) => !aliased.has(`${p.type}|${nameKey(p.name)}`))
        .map((p) => ({ ...p, bankName: "Pending", accountNumber: "Pending" }));
    if (data.length) await db.partner.createMany({ data, skipDuplicates: true });
}

async function applyPlan(plan: SyncPlan, now: Date): Promise<{ restored: number }> {
    await ensurePartners(plan);

    if (plan.creates.length) {
        const rows = plan.creates.map((bill) => ({ id: randomUUID(), bill }));
        await db.$transaction([
            db.transaction.createMany({
                data: rows.map(({ id, bill }) => ({
                    id,
                    ...sheetFields(bill, now),
                    receivedStatus: PaymentMethod.BANK,
                    paymentStatus: PaymentStatus.UNPAID,
                    amountReceived: toDecimal(0),
                })),
            }),
            db.purchaseLeg.createMany({ data: rows.map(({ id, bill }) => legFields(bill, id)) }),
        ]);
    }

    let restored = 0;
    if (plan.updates.length) {
        const current = await db.transaction.findMany({
            where: { id: { in: plan.updates.map((u) => u.id) } },
            select: { id: true, amountReceived: true, voidReason: true },
        });
        const byId = new Map(current.map((c) => [c.id, c]));
        for (const { id, bill, restore } of plan.updates) {
            const cur = byId.get(id);
            if (!cur) continue;
            const unvoid = restore && cur.voidReason === REMOVED_FROM_SHEET_REASON;
            // A bill the owner voided stays voided, so it does not count as restored.
            if (unvoid) restored++;
            await db.$transaction([
                db.transaction.update({
                    where: { id },
                    data: {
                        ...sheetFields(bill, now),
                        paymentStatus: derivePaymentStatus(bill.salesAmount, Number(cur.amountReceived)),
                        ...(restore ? { removedFromSheet: false } : {}),
                        ...(unvoid ? { isVoided: false, voidReason: null, voidedAt: null } : {}),
                    },
                }),
                db.purchaseLeg.deleteMany({ where: { transactionId: id } }),
                db.purchaseLeg.create({ data: legFields(bill, id) }),
            ]);
        }
    }

    if (plan.moves.length) {
        await db.$transaction(
            plan.moves.map((m) =>
                db.transaction.update({ where: { id: m.id }, data: { sheetTab: m.tab, sheetRow: m.row } })
            )
        );
    }

    if (plan.removals.length) {
        const ids = plan.removals.map((r) => r.id);
        await db.$transaction([
            // A bill the owner already voided keeps the owner's reason.
            db.transaction.updateMany({
                where: { id: { in: ids }, isVoided: false },
                data: { isVoided: true, voidReason: REMOVED_FROM_SHEET_REASON, voidedAt: now, removedFromSheet: true },
            }),
            db.transaction.updateMany({
                where: { id: { in: ids }, isVoided: true },
                data: { removedFromSheet: true },
            }),
        ]);
    }

    return { restored };
}

/** Proposes look-alike partner names for the owner to confirm on the sync page. */
export async function proposeNameReviews(): Promise<number> {
    const [partners, reviews] = await Promise.all([
        db.partner.findMany({ select: { id: true, name: true, type: true, createdAt: true } }),
        db.partnerNameReview.findMany({ select: { type: true, nameKey: true } }),
    ]);
    const decided = new Set(reviews.map((r) => `${r.type}|${r.nameKey}`));
    const candidates = findLookAlikePartners(partners, decided);
    if (!candidates.length) return 0;
    const res = await db.partnerNameReview.createMany({
        data: candidates.map((c) => ({
            type: c.type,
            name: c.name,
            nameKey: c.nameKey,
            suggestedPartnerId: c.suggestedPartnerId,
        })),
        skipDuplicates: true,
    });
    return res.count;
}

export async function runSheetSync(params: { trigger: SyncTrigger; userName?: string | null }): Promise<SyncOutcome> {
    const config = getSheetConfig();
    if (!config) {
        return { ok: false, error: "Google Sheet sync is not set up: GOOGLE_SHEET_ID, GOOGLE_SA_EMAIL and GOOGLE_SA_PRIVATE_KEY must be set." };
    }

    // A sync that crashed without finishing would otherwise block every later one.
    await db.sheetSyncRun.updateMany({
        where: { status: SyncStatus.RUNNING, startedAt: { lt: new Date(Date.now() - STALE_RUN_MS) } },
        data: { status: SyncStatus.FAILED, finishedAt: new Date(), message: "Did not finish (stopped or timed out)" },
    });

    // The database allows only one RUNNING row, so two syncs can never overlap.
    let run;
    try {
        run = await db.sheetSyncRun.create({
            data: { trigger: params.trigger, userName: params.userName ?? null },
        });
    } catch (error: unknown) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            return { ok: false, error: SYNC_BUSY_MESSAGE };
        }
        throw error;
    }
    const now = new Date();

    try {
        const tabs = await readSheetTabs(config);
        const parsed = parseSheet(tabs);

        const [partners, aliases, fiscalYears, existing] = await Promise.all([
            db.partner.findMany({ select: { id: true, name: true, type: true, createdAt: true } }),
            db.partnerAlias.findMany({ select: { type: true, aliasKey: true, partnerId: true } }),
            db.financialYear.findMany({
                select: { id: true, label: true, status: true, startDateAD: true, endDateAD: true },
            }),
            db.transaction.findMany({
                select: {
                    id: true,
                    fiscalYearId: true,
                    salesBillNo: true,
                    source: true,
                    sheetRowHash: true,
                    sheetTab: true,
                    sheetRow: true,
                    removedFromSheet: true,
                },
            }),
        ]);

        const plan = planSync({
            parsed,
            fiscalYears,
            existing,
            resolveName: createNameResolver(partners, aliases),
        });

        const { restored } = await applyPlan(plan, now);
        await proposeNameReviews();

        const unknownSuppliers = [...plan.creates, ...plan.updates.map((u) => u.bill)].filter(
            (b) => b.purchasePartyName === UNKNOWN_SUPPLIER
        ).length;
        const issues: SyncIssueInput[] = plan.issues;
        const errors = issues.filter((i) => i.level === "ERROR").length;
        const warnings = issues.length - errors;

        const appTotal = await db.transaction.aggregate({
            where: { source: BillSource.SHEET, isVoided: false, fiscalYear: { status: FiscalYearStatus.OPEN } },
            _sum: { salesAmount: true },
        });

        if (issues.length) {
            await db.sheetSyncIssue.createMany({
                data: issues.map((i) => ({
                    runId: run.id,
                    level: i.level,
                    tab: i.tab ?? null,
                    row: i.row ?? null,
                    billNo: i.billNo ?? null,
                    message: i.message.slice(0, 500),
                })),
            });
        }

        const notes = [
            parsed.ignoredTabs.length ? `Tabs without bills, ignored: ${parsed.ignoredTabs.join(", ")}.` : "",
            unknownSuppliers ? `${unknownSuppliers} changed bill(s) have no "Purchased From" supplier.` : "",
        ].filter(Boolean);

        await db.sheetSyncRun.update({
            where: { id: run.id },
            data: {
                status: SyncStatus.SUCCESS,
                finishedAt: new Date(),
                tabsRead: parsed.billTabs.length,
                rowsRead: parsed.rowsRead,
                created: plan.creates.length,
                updated: plan.updates.length - restored,
                removed: plan.removals.length,
                restored,
                unchanged: plan.unchanged,
                errorCount: errors,
                warningCount: warnings,
                sheetTotal: new Prisma.Decimal(plan.sheetTotal),
                appTotal: appTotal._sum.salesAmount ?? new Prisma.Decimal(0),
                message: notes.join(" ") || null,
            },
        });

        return {
            ok: true,
            runId: run.id,
            created: plan.creates.length,
            updated: plan.updates.length - restored,
            removed: plan.removals.length,
            restored,
            errors,
            warnings,
        };
    } catch (error: unknown) {
        const message =
            error instanceof SheetConfigError ? error.message : publicErrorMessage(error, "The sync failed unexpectedly. Try again; if it keeps failing, check the server logs.");
        await db.sheetSyncRun.update({
            where: { id: run.id },
            data: { status: SyncStatus.FAILED, finishedAt: new Date(), message },
        });
        return { ok: false, runId: run.id, error: message };
    }
}

