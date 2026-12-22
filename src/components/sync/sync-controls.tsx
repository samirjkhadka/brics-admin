"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, RefreshCw, X } from "lucide-react";
import { ButtonWithIcon } from "@/components/ui/button-with-icon";
import { answerNameReview, syncSheetNow } from "@/app/actions/sheet-sync";

export function SyncNowButton({ disabled }: { disabled?: boolean }) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

    const onClick = async () => {
        setBusy(true);
        setMessage(null);
        const res = await syncSheetNow();
        if (res.success) {
            const d = res.data;
            const parts = [
                `${d.created} added`,
                `${d.updated} changed`,
                `${d.removed} removed`,
                d.restored ? `${d.restored} restored` : "",
            ].filter(Boolean);
            setMessage({
                ok: d.errors === 0,
                text: `Sync finished: ${parts.join(", ")}.${d.errors ? ` ${d.errors} row(s) could not be read — see below.` : ""}`,
            });
        } else {
            setMessage({ ok: false, text: res.error });
        }
        setBusy(false);
        router.refresh();
    };

    return (
        <div className="space-y-2">
            <ButtonWithIcon
                icon={RefreshCw}
                onClick={onClick}
                disabled={busy || disabled}
                className="bg-brand-red hover:bg-brand-red-dark disabled:opacity-50 text-white px-5 py-2.5 rounded-lg font-bold text-sm"
            >
                {busy ? "Syncing…" : "Sync now"}
            </ButtonWithIcon>
            {message && (
                <p className={`text-sm font-semibold ${message.ok ? "text-emerald-700" : "text-amber-700"}`}>{message.text}</p>
            )}
        </div>
    );
}

export function NameReviewButtons({ reviewId, canDecide }: { reviewId: string; canDecide: boolean }) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    if (!canDecide) return <span className="text-xs text-slate-400">Super admin decides</span>;

    const decide = async (decision: "SAME" | "DIFFERENT") => {
        setBusy(true);
        setError("");
        const res = await answerNameReview(reviewId, decision);
        if (!res.success) setError(res.error);
        setBusy(false);
        router.refresh();
    };

    return (
        <div className="flex flex-wrap items-center gap-2">
            <ButtonWithIcon
                icon={Check}
                iconSize={14}
                disabled={busy}
                onClick={() => decide("SAME")}
                className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-3 py-1.5 rounded-lg font-bold text-xs"
            >
                Same — merge
            </ButtonWithIcon>
            <ButtonWithIcon
                icon={X}
                iconSize={14}
                disabled={busy}
                onClick={() => decide("DIFFERENT")}
                className="bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-700 px-3 py-1.5 rounded-lg font-bold text-xs"
            >
                Different
            </ButtonWithIcon>
            {error && <span className="text-xs text-red-600">{error}</span>}
        </div>
    );
}
