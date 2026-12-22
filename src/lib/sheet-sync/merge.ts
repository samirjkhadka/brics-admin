import "server-only";
import { NameReviewStatus, PartnerType, Prisma } from "@prisma/client";
import db from "@/lib/db";
import { isSyncRunning, SYNC_BUSY_MESSAGE } from "./run";

/**
 * The owner's answer to "is this the same customer/supplier?".
 * SAME: the duplicate partner is merged into the suggested one. Its bills, receipts,
 * supplier payments and opening balances move across, and its spelling is remembered
 * as an alias so future syncs use the kept name. DIFFERENT: never asked again.
 */
export async function decideNameReview(
    reviewId: string,
    decision: "SAME" | "DIFFERENT",
    userName: string | null
): Promise<{ ok: true; merged?: { from: string; into: string } } | { ok: false; error: string }> {
    const review = await db.partnerNameReview.findUnique({
        where: { id: reviewId },
        include: { suggestedPartner: true },
    });
    if (!review) return { ok: false, error: "This question was already answered or no longer applies" };
    if (review.status !== NameReviewStatus.PENDING) return { ok: false, error: "This question was already answered" };

    if (await isSyncRunning()) return { ok: false, error: SYNC_BUSY_MESSAGE };

    const decided = { decidedAt: new Date(), decidedBy: userName };

    if (decision === "DIFFERENT") {
        await db.partnerNameReview.update({
            where: { id: reviewId },
            data: { status: NameReviewStatus.DIFFERENT, ...decided },
        });
        return { ok: true };
    }

    const keep = review.suggestedPartner;
    const dup = await db.partner.findUnique({ where: { name_type: { name: review.name, type: review.type } } });

    await db.$transaction(
        async (tx) => {
            await tx.partnerAlias.upsert({
                where: { type_aliasKey: { type: review.type, aliasKey: review.nameKey } },
                create: { type: review.type, aliasKey: review.nameKey, partnerId: keep.id },
                update: { partnerId: keep.id },
            });

            if (dup && dup.id !== keep.id) {
                const sameName = { equals: dup.name, mode: "insensitive" as const };

                if (review.type === PartnerType.CUSTOMER) {
                    await tx.transaction.updateMany({ where: { partyName: sameName }, data: { partyName: keep.name } });
                    await tx.paymentReceipt.updateMany({
                        where: { OR: [{ partnerId: dup.id }, { partyName: sameName }] },
                        data: { partnerId: keep.id, partyName: keep.name },
                    });
                } else {
                    await tx.transaction.updateMany({
                        where: { purchasePartyName: sameName },
                        data: { purchasePartyName: keep.name },
                    });
                    await tx.purchaseLeg.updateMany({
                        where: { purchasePartyName: sameName },
                        data: { purchasePartyName: keep.name },
                    });
                    await tx.supplierPayment.updateMany({
                        where: { OR: [{ partnerId: dup.id }, { supplierName: sameName }] },
                        data: { partnerId: keep.id, supplierName: keep.name },
                    });
                }

                const balances = await tx.partnerFiscalBalance.findMany({ where: { partnerId: dup.id } });
                for (const b of balances) {
                    const target = await tx.partnerFiscalBalance.findUnique({
                        where: { partnerId_fiscalYearId: { partnerId: keep.id, fiscalYearId: b.fiscalYearId } },
                    });
                    if (!target) {
                        await tx.partnerFiscalBalance.create({
                            data: {
                                partnerId: keep.id,
                                fiscalYearId: b.fiscalYearId,
                                openingBalance: b.openingBalance,
                                closingBalance: b.closingBalance,
                            },
                        });
                        continue;
                    }
                    const closing =
                        target.closingBalance == null && b.closingBalance == null
                            ? null
                            : (target.closingBalance ?? new Prisma.Decimal(0)).add(b.closingBalance ?? 0);
                    await tx.partnerFiscalBalance.update({
                        where: { id: target.id },
                        data: { openingBalance: target.openingBalance.add(b.openingBalance), closingBalance: closing },
                    });
                }

                await tx.partnerAlias.updateMany({ where: { partnerId: dup.id }, data: { partnerId: keep.id } });
                // Open questions about the duplicate no longer apply; the next sync asks
                // again against the kept partner if a name still looks alike.
                await tx.partnerNameReview.deleteMany({
                    where: {
                        id: { not: reviewId },
                        status: NameReviewStatus.PENDING,
                        OR: [{ suggestedPartnerId: dup.id }, { type: review.type, name: dup.name }],
                    },
                });

                // Keep contact and bank details the kept partner is missing.
                const fill: Record<string, string> = {};
                for (const f of ["contactPerson", "contactNo", "email", "vatNo", "address", "branch", "accountHolderName"] as const) {
                    if (!keep[f] && dup[f]) fill[f] = dup[f]!;
                }
                if (keep.bankName === "Pending" && dup.bankName !== "Pending") fill.bankName = dup.bankName;
                if (keep.accountNumber === "Pending" && dup.accountNumber !== "Pending") fill.accountNumber = dup.accountNumber;
                if (Object.keys(fill).length) await tx.partner.update({ where: { id: keep.id }, data: fill });

                await tx.partner.delete({ where: { id: dup.id } });
            }

            // The review row may have been removed with the duplicate partner if it pointed at it.
            await tx.partnerNameReview.updateMany({
                where: { id: reviewId },
                data: { status: NameReviewStatus.SAME, ...decided },
            });
        },
        { timeout: 30_000 }
    );

    return { ok: true, merged: dup ? { from: dup.name, into: keep.name } : undefined };
}
