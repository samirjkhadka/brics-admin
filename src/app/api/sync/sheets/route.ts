import { NextRequest, NextResponse } from "next/server";
import { SyncTrigger } from "@prisma/client";
import {
    assertCronConfigured,
    cronMisconfiguredResponse,
    cronUnauthorizedResponse,
    verifyCronBearer,
} from "@/lib/security/cron-auth";
import { runSheetSync } from "@/lib/sheet-sync/run";

/** Nightly Google Sheet sync, called by netlify/functions/nightly-sheet-sync.mts with CRON_SECRET. */
export async function GET(req: NextRequest) {
    if (!assertCronConfigured()) return cronMisconfiguredResponse();
    if (!verifyCronBearer(req.headers.get("authorization"))) return cronUnauthorizedResponse();

    const result = await runSheetSync({ trigger: SyncTrigger.SCHEDULED, userName: "Nightly sync" });
    return NextResponse.json(result, { status: result.ok ? 200 : 500 });
}
