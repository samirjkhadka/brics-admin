import { PartnerType } from "@prisma/client";

/** Comparison key for a name: upper case, punctuation removed, single spaces. */
export function nameKey(name: string | null | undefined): string {
    return (name ?? "")
        .normalize("NFKC")
        .toUpperCase()
        .replace(/[^\p{L}\p{N}&]+/gu, " ")
        .trim()
        .replace(/\s+/g, " ");
}

/** Display form of a name as typed: trimmed, single spaces. */
export function cleanName(name: string | null | undefined): string {
    return (name ?? "").trim().replace(/\s+/g, " ");
}

/** Edit distance where swapping two neighbouring letters counts as one typo. */
function editDistance(a: string, b: string): number {
    if (a === b) return 0;
    const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
        Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
    );
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
            }
        }
    }
    return d[a.length][b.length];
}

/**
 * True when two names probably mean the same partner but are not spelled the same:
 * a small typo ("SUJAN BASNET" / "SUJAN BASENT"), a missing letter or plural, or an
 * abbreviated word ("SUJAN B" / "SUJAN BASNET").
 */
export function looksAlike(a: string, b: string): boolean {
    const ka = nameKey(a);
    const kb = nameKey(b);
    if (!ka || !kb) return false;
    if (ka === kb) return true;

    const maxLen = Math.max(ka.length, kb.length);
    if (maxLen >= 6 && 1 - editDistance(ka, kb) / maxLen >= 0.85) return true;

    const ta = ka.split(" ");
    const tb = kb.split(" ");
    if (ta.length >= 2 && ta.length === tb.length && ta[0] === tb[0]) {
        return ta.every((t, i) => tb[i].startsWith(t) || t.startsWith(tb[i]));
    }
    return false;
}

export type PartnerForNames = {
    id: string;
    name: string;
    type: PartnerType;
    createdAt: Date;
};

export type AliasForNames = { type: PartnerType; aliasKey: string; partnerId: string };

/**
 * Resolves names read from the sheet to the partner name already in the app:
 * an exact match after normalizing case and spacing, or an alias the owner confirmed.
 * Anything else keeps the name as typed.
 */
export function createNameResolver(partners: PartnerForNames[], aliases: AliasForNames[]) {
    const byId = new Map(partners.map((p) => [p.id, p]));
    const byKey = new Map<string, string>();
    // Oldest partner wins when two share a key, so names stay stable between syncs.
    for (const p of [...partners].sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime())) {
        const k = `${p.type}|${nameKey(p.name)}`;
        if (!byKey.has(k)) byKey.set(k, p.name);
    }
    for (const a of aliases) {
        const target = byId.get(a.partnerId);
        if (target) byKey.set(`${a.type}|${a.aliasKey}`, target.name);
    }

    return (type: PartnerType, raw: string): string => {
        const cleaned = cleanName(raw);
        if (!cleaned) return cleaned;
        return byKey.get(`${type}|${nameKey(cleaned)}`) ?? cleaned;
    };
}

export type NameReviewCandidate = {
    type: PartnerType;
    /** The newer or less-used partner, proposed to be merged into the suggested one. */
    name: string;
    nameKey: string;
    duplicatePartnerId: string;
    suggestedPartnerId: string;
};

/**
 * Finds pairs of partners of the same type whose names look alike and that the owner
 * has not decided on yet. The newer, less-used partner is proposed as the duplicate.
 */
export function findLookAlikePartners(
    partners: (PartnerForNames & { usage?: number })[],
    decidedKeys: Set<string>
): NameReviewCandidate[] {
    const out: NameReviewCandidate[] = [];
    const proposed = new Set<string>();

    const rank = (p: PartnerForNames & { usage?: number }) => [-(p.usage ?? 0), p.createdAt.getTime()];
    const sorted = [...partners].sort((x, y) => {
        const [ux, cx] = rank(x);
        const [uy, cy] = rank(y);
        return ux - uy || cx - cy;
    });

    for (let i = 0; i < sorted.length; i++) {
        for (let j = i + 1; j < sorted.length; j++) {
            const keep = sorted[i];
            const dup = sorted[j];
            if (keep.type !== dup.type) continue;
            const dupKey = nameKey(dup.name);
            const reviewKey = `${dup.type}|${dupKey}`;
            if (decidedKeys.has(reviewKey) || proposed.has(reviewKey)) continue;
            if (!looksAlike(keep.name, dup.name)) continue;
            proposed.add(reviewKey);
            out.push({
                type: dup.type,
                name: dup.name,
                nameKey: dupKey,
                duplicatePartnerId: dup.id,
                suggestedPartnerId: keep.id,
            });
        }
    }
    return out;
}
