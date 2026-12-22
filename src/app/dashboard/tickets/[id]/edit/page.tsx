import db from "@/lib/db";
import { PartnerType, Role } from "@prisma/client";
import { notFound, redirect } from "next/navigation";
import TicketEntryForm from "@/components/tickets/ticket-form";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { enforcePageRole, RoleGate } from "@/components/auth/role-gate";

export default async function EditTransactionPage({
    params,
}: {
    params: Promise<{ id: string }>;
}) {
    await enforcePageRole([Role.SUPERADMIN, Role.ADMIN]);

    const { id } = await params;
    const [tx, partners] = await Promise.all([
        db.transaction.findUnique({
            where: { id },
            include: { purchaseLegs: { orderBy: { legIndex: "asc" } } },
        }),
        db.partner.findMany({
            where: { isActive: true },
            orderBy: { name: "asc" },
            select: { id: true, name: true, type: true, vatNo: true, contactNo: true, bankName: true },
        }),
    ]);

    if (!tx) notFound();
    // Sheet bills are corrected in the Google Sheet; the detail page explains where.
    if (tx.source === "SHEET") redirect(`/dashboard/tickets/${tx.id}`);

    const customerPartners = partners.filter((p) => p.type === PartnerType.CUSTOMER);
    const supplierPartners = partners.filter((p) => p.type === PartnerType.SUPPLIER);

    return (
        <RoleGate allowed={[Role.SUPERADMIN, Role.ADMIN]}>
        <div className="space-y-6">
            <div className="max-w-5xl mx-auto px-4 pt-8">
                <Link
                    href="/dashboard/tickets"
                    className="flex items-center gap-2 text-slate-500 hover:text-brand-red font-semibold transition-colors"
                >
                    <ArrowLeft size={18} />
                    Back to Registry
                </Link>
            </div>
            <TicketEntryForm
                customerPartners={JSON.parse(JSON.stringify(customerPartners))}
                supplierPartners={JSON.parse(JSON.stringify(supplierPartners))}
                initialData={JSON.parse(
                    JSON.stringify({
                        ...tx,
                        purchaseAmount: Number(tx.purchaseAmount),
                        salesAmount: Number(tx.salesAmount),
                        exemptAmount: Number(tx.exemptAmount),
                        purchaseLegs: tx.purchaseLegs.map((leg) => ({
                            ...leg,
                            purchaseAmount: Number(leg.purchaseAmount),
                            lineSalesAmount: Number(leg.lineSalesAmount),
                            exemptAmount: Number(leg.exemptAmount),
                        })),
                    })
                )}
            />
        </div>
        </RoleGate>
    );
}
