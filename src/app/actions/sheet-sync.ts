"use server";

import { revalidatePath } from "next/cache";
import { Role, SyncTrigger } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { writeAuditLog } from "@/lib/audit/log";
import { runSheetSync } from "@/lib/sheet-sync/run";
import { decideNameReview } from "@/lib/sheet-sync/merge";

function revalidateSyncedPages() {
    for (const p of [
        "/dashboard",
        "/dashboard/sync",
        "/dashboard/tickets",
        "/dashboard/partners",
        "/dashboard/reports/statements",
        "/dashboard/reports/balance-confirmation",
        "/dashboard/reports/vat",
    ]) {
        revalidatePath(p);
    }
}

export async function syncSheetNow() {
    const auth = await requireRole([Role.SUPERADMIN, Role.ADMIN]);
    if (!auth.ok) return { success: false as const, error: auth.error };

    const result = await runSheetSync({ trigger: SyncTrigger.MANUAL, userName: auth.session.user.name });

    await writeAuditLog({
        userId: auth.session.user.id,
        userName: auth.session.user.name,
        action: "SHEET_SYNC",
        entityType: "SheetSyncRun",
        entityId: result.runId ?? "none",
        metadata: result.ok
            ? { created: result.created, updated: result.updated, removed: result.removed, restored: result.restored, errors: result.errors }
            : { error: result.error },
    });
    revalidateSyncedPages();

    return result.ok ? { success: true as const, data: result } : { success: false as const, error: result.error };
}

export async function answerNameReview(reviewId: string, decision: "SAME" | "DIFFERENT") {
    const auth = await requireRole([Role.SUPERADMIN]);
    if (!auth.ok) return { success: false as const, error: auth.error };
    if (decision !== "SAME" && decision !== "DIFFERENT") return { success: false as const, error: "Invalid answer" };

    const result = await decideNameReview(reviewId, decision, auth.session.user.name ?? null);
    if (!result.ok) return { success: false as const, error: result.error };

    await writeAuditLog({
        userId: auth.session.user.id,
        userName: auth.session.user.name,
        action: decision === "SAME" ? "MERGE_PARTNER_NAMES" : "KEEP_PARTNER_NAMES_APART",
        entityType: "PartnerNameReview",
        entityId: reviewId,
        metadata: result.merged ?? undefined,
    });
    revalidateSyncedPages();
    return { success: true as const };
}
