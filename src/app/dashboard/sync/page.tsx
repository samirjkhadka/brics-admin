import Link from "next/link";
import db from "@/lib/db";
import { BillSource, FiscalYearStatus, NameReviewStatus, Role, SyncIssueLevel, SyncStatus } from "@prisma/client";
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Users, XCircle } from "lucide-react";
import { enforcePageRole } from "@/components/auth/role-gate";
import { NameReviewButtons, SyncNowButton } from "@/components/sync/sync-controls";
import { describeSheetConfig } from "@/lib/sheet-sync/google";
import { formatNPR } from "@/lib/utils/format-currency";

const when = (d: Date | null) =>
    d ? d.toLocaleString("en-GB", { timeZone: "Asia/Kathmandu", dateStyle: "medium", timeStyle: "short" }) : "—";

export default async function SheetSyncPage() {
    const session = await enforcePageRole([Role.SUPERADMIN, Role.ADMIN]);
    const canDecide = session.user.role === Role.SUPERADMIN;
    const setup = describeSheetConfig();
    const configured = setup.sheetIdSet && setup.privateKeySet && Boolean(setup.serviceAccountEmail);

    const [appBills, runs, lastSuccess, reviews] = await Promise.all([
        db.transaction.count({
            where: { source: BillSource.APP, isVoided: false, fiscalYear: { status: FiscalYearStatus.OPEN } },
        }),
        db.sheetSyncRun.findMany({ orderBy: { startedAt: "desc" }, take: 10 }),
        db.sheetSyncRun.findFirst({
            where: { status: SyncStatus.SUCCESS },
            orderBy: { startedAt: "desc" },
            include: { issues: true },
        }),
        db.partnerNameReview.findMany({
            where: { status: NameReviewStatus.PENDING },
            include: { suggestedPartner: { select: { name: true } } },
            orderBy: { createdAt: "asc" },
        }),
    ]);

    const issues = [...(lastSuccess?.issues ?? [])].sort(
        (a, b) =>
            (a.level === b.level ? 0 : a.level === SyncIssueLevel.ERROR ? -1 : 1) ||
            (a.tab ?? "").localeCompare(b.tab ?? "") ||
            (a.row ?? 0) - (b.row ?? 0)
    );
    const latest = runs[0];
    const sheetTotal = Number(lastSuccess?.sheetTotal ?? 0);
    const appTotal = Number(lastSuccess?.appTotal ?? 0);
    const totalsMatch = lastSuccess && Math.abs(sheetTotal - appTotal) < 0.5;

    return (
        <div className="max-w-5xl mx-auto space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <h1 className="text-3xl font-black text-slate-900">Google Sheet Sync</h1>
                    <p className="text-sm text-slate-500 mt-1">
                        Bills are entered in your Google Sheet and copied here every night at 01:30, or when you press Sync now.
                        To correct a bill, change it in the sheet.
                    </p>
                </div>
                <SyncNowButton disabled={!configured} />
            </div>

            {!configured && (
                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 text-sm text-amber-900 space-y-2">
                    <p className="font-bold">The sheet connection is not set up yet.</p>
                    <p>
                        Missing in Netlify:{" "}
                        {[
                            !setup.sheetIdSet && "GOOGLE_SHEET_ID",
                            !setup.serviceAccountEmail && "GOOGLE_SA_EMAIL",
                            !setup.privateKeySet && "GOOGLE_SA_PRIVATE_KEY",
                        ]
                            .filter(Boolean)
                            .join(", ")}
                        . Follow the setup guide, then redeploy.
                    </p>
                </div>
            )}

            {setup.serviceAccountEmail && (
                <div className="bg-white border border-slate-200 rounded-2xl p-5 text-sm flex items-start gap-3">
                    <FileSpreadsheet className="text-brand-red flex-shrink-0" size={20} />
                    <div>
                        <p className="text-slate-700">
                            Share your sheet as <b>Viewer</b> with:{" "}
                            <code className="bg-slate-100 px-1.5 py-0.5 rounded text-xs break-all">{setup.serviceAccountEmail}</code>
                        </p>
                        <p className="text-slate-500 text-xs mt-1">The app can only read the sheet; it never changes it.</p>
                    </div>
                </div>
            )}

            {appBills > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 text-sm text-amber-900 flex gap-3">
                    <AlertTriangle size={20} className="flex-shrink-0" />
                    <div>
                        <p className="font-bold">
                            {appBills} bill(s) in the open year were entered in the app, not the sheet.
                        </p>
                        <p>
                            If the same sales are also in the sheet, they are counted twice. Void or delete the app copies under{" "}
                            <Link href="/dashboard/tickets" className="underline font-semibold">All Transactions</Link>.
                        </p>
                    </div>
                </div>
            )}

            {latest?.status === SyncStatus.FAILED && (
                <div className="bg-red-50 border border-red-200 rounded-2xl p-5 text-sm text-red-800 flex gap-3">
                    <XCircle size={20} className="flex-shrink-0" />
                    <div>
                        <p className="font-bold">Last sync failed ({when(latest.startedAt)})</p>
                        <p>{latest.message}</p>
                    </div>
                </div>
            )}

            {lastSuccess && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="bg-white border border-slate-200 rounded-2xl p-5">
                        <p className="text-xs font-bold uppercase text-slate-400">Last successful sync</p>
                        <p className="text-lg font-black text-slate-900 mt-1">{when(lastSuccess.startedAt)}</p>
                        <p className="text-xs text-slate-500 mt-1">
                            {lastSuccess.tabsRead} tab(s), {lastSuccess.rowsRead} bill row(s) read
                        </p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-2xl p-5">
                        <p className="text-xs font-bold uppercase text-slate-400">Changes</p>
                        <p className="text-sm text-slate-700 mt-1">
                            <b>{lastSuccess.created}</b> added · <b>{lastSuccess.updated}</b> changed ·{" "}
                            <b>{lastSuccess.removed}</b> removed{lastSuccess.restored ? <> · <b>{lastSuccess.restored}</b> restored</> : null} ·{" "}
                            {lastSuccess.unchanged} unchanged
                        </p>
                        {lastSuccess.message && <p className="text-xs text-slate-500 mt-2">{lastSuccess.message}</p>}
                    </div>
                    <div
                        className={`border rounded-2xl p-5 ${totalsMatch ? "bg-emerald-50 border-emerald-200" : "bg-amber-50 border-amber-200"}`}
                    >
                        <p className="text-xs font-bold uppercase text-slate-500 flex items-center gap-1">
                            {totalsMatch ? <CheckCircle2 size={14} className="text-emerald-600" /> : <AlertTriangle size={14} className="text-amber-600" />}
                            Sales total check (open year)
                        </p>
                        <p className="text-sm mt-1">Sheet: <b>{formatNPR(sheetTotal)}</b></p>
                        <p className="text-sm">App: <b>{formatNPR(appTotal)}</b></p>
                        {!totalsMatch && (
                            <p className="text-xs text-amber-800 mt-1">
                                Differences come from rows that could not be read, or bills voided in the app.
                            </p>
                        )}
                    </div>
                </div>
            )}

            {reviews.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                    <div className="px-5 py-4 border-b border-slate-100 flex items-center gap-2">
                        <Users size={18} className="text-brand-red" />
                        <h2 className="font-black text-slate-900">Are these the same? ({reviews.length})</h2>
                    </div>
                    <ul className="divide-y divide-slate-100">
                        {reviews.map((r) => (
                            <li key={r.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-sm">
                                <span>
                                    <span className="text-xs font-bold uppercase text-slate-400 mr-2">
                                        {r.type === "CUSTOMER" ? "Customer" : "Supplier"}
                                    </span>
                                    <b>{r.name}</b> <span className="text-slate-400">looks like</span> <b>{r.suggestedPartner.name}</b>
                                </span>
                                <NameReviewButtons reviewId={r.id} canDecide={canDecide} />
                            </li>
                        ))}
                    </ul>
                    <p className="px-5 py-3 text-xs text-slate-500 bg-slate-50">
                        &quot;Same&quot; moves the first name&apos;s bills and payments to the second and remembers the spelling for future syncs.
                    </p>
                </div>
            )}

            {lastSuccess && (
                <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                    <div className="px-5 py-4 border-b border-slate-100">
                        <h2 className="font-black text-slate-900">
                            Sync issues{" "}
                            <span className="text-sm font-semibold text-slate-500">
                                ({lastSuccess.errorCount} not synced, {lastSuccess.warningCount} to check)
                            </span>
                        </h2>
                        <p className="text-xs text-slate-500 mt-1">
                            Rows marked &quot;Not synced&quot; keep their last good version in the app. Fix them in the sheet and sync again.
                        </p>
                    </div>
                    {issues.length === 0 ? (
                        <p className="px-5 py-6 text-sm text-emerald-700 font-semibold">No issues: every row was read cleanly.</p>
                    ) : (
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="bg-slate-50 text-xs font-bold uppercase text-slate-500">
                                    <th className="px-4 py-2 text-left">Status</th>
                                    <th className="px-4 py-2 text-left">Tab</th>
                                    <th className="px-4 py-2 text-right">Row</th>
                                    <th className="px-4 py-2 text-left">Bill</th>
                                    <th className="px-4 py-2 text-left">What to check</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                                {issues.map((i) => (
                                    <tr key={i.id}>
                                        <td className="px-4 py-2 whitespace-nowrap">
                                            {i.level === SyncIssueLevel.ERROR ? (
                                                <span className="text-xs font-bold bg-red-100 text-red-700 px-2 py-0.5 rounded">Not synced</span>
                                            ) : (
                                                <span className="text-xs font-bold bg-amber-100 text-amber-800 px-2 py-0.5 rounded">Check</span>
                                            )}
                                        </td>
                                        <td className="px-4 py-2 text-slate-600">{i.tab ?? "—"}</td>
                                        <td className="px-4 py-2 text-right font-mono text-xs">{i.row ?? "—"}</td>
                                        <td className="px-4 py-2 font-mono text-xs">{i.billNo ?? "—"}</td>
                                        <td className="px-4 py-2 text-slate-700">{i.message}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            )}

            {runs.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                    <h2 className="px-5 py-4 border-b border-slate-100 font-black text-slate-900">Recent syncs</h2>
                    <table className="w-full text-sm">
                        <thead>
                            <tr className="bg-slate-50 text-xs font-bold uppercase text-slate-500">
                                <th className="px-4 py-2 text-left">When</th>
                                <th className="px-4 py-2 text-left">By</th>
                                <th className="px-4 py-2 text-left">Result</th>
                                <th className="px-4 py-2 text-right">Added</th>
                                <th className="px-4 py-2 text-right">Changed</th>
                                <th className="px-4 py-2 text-right">Removed</th>
                                <th className="px-4 py-2 text-right">Issues</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                            {runs.map((r) => (
                                <tr key={r.id}>
                                    <td className="px-4 py-2 whitespace-nowrap text-slate-600">{when(r.startedAt)}</td>
                                    <td className="px-4 py-2 text-slate-600">{r.userName ?? (r.trigger === "SCHEDULED" ? "Nightly sync" : "—")}</td>
                                    <td className="px-4 py-2">
                                        {r.status === SyncStatus.SUCCESS && <span className="text-emerald-700 font-semibold">Done</span>}
                                        {r.status === SyncStatus.RUNNING && <span className="text-slate-500">Running…</span>}
                                        {r.status === SyncStatus.FAILED && (
                                            <span className="text-red-700 font-semibold" title={r.message ?? ""}>Failed</span>
                                        )}
                                    </td>
                                    <td className="px-4 py-2 text-right">{r.created}</td>
                                    <td className="px-4 py-2 text-right">{r.updated + r.restored}</td>
                                    <td className="px-4 py-2 text-right">{r.removed}</td>
                                    <td className="px-4 py-2 text-right">{r.errorCount + r.warningCount}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
