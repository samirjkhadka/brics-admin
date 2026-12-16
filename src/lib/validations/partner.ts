import { PartnerEntityType, PartnerType } from "@prisma/client";
import { z } from "zod";

export const partnerSchema = z
    .object({
        name: z.string().min(1, "Partner name is required"),
        type: z.nativeEnum(PartnerType),
        entityType: z.nativeEnum(PartnerEntityType).default(PartnerEntityType.BUSINESS),
        contactPerson: z.string().optional().nullable(),
        contactNo: z.string().optional().nullable(),
        email: z
            .string()
            .optional()
            .nullable()
            .refine((val) => !val || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val), {
                message: "Valid email required",
            }),
        vatNo: z.string().optional().nullable(),
        bankName: z.string().optional().nullable(),
        accountNumber: z.string().optional().nullable(),
        accountHolderName: z.string().optional().nullable(),
        branch: z.string().optional().nullable(),
        address: z.string().optional().nullable(),
        remarks: z.string().optional().nullable(),
        isActive: z.boolean().default(true),
    })
    // Fields left out of the input stay undefined so an update keeps the stored value
    // (Prisma ignores undefined); a create falls back to the DB default ("Pending").
    .transform((data) => ({
        ...data,
        bankName: data.bankName === undefined ? undefined : data.bankName?.trim() || "Pending",
        accountNumber:
            data.accountNumber === undefined ? undefined : data.accountNumber?.trim() || "Pending",
    }));

export type PartnerInput = z.infer<typeof partnerSchema>;
