import { describe, expect, it } from "vitest";
import { PartnerType } from "@prisma/client";
import { cleanName, createNameResolver, findLookAlikePartners, looksAlike, nameKey } from "./names";

const C = PartnerType.CUSTOMER;
const S = PartnerType.SUPPLIER;
const d = (n: number) => new Date(2026, 6, n);

describe("nameKey / cleanName", () => {
    it("ignores case, punctuation and extra spaces", () => {
        expect(nameKey("  Sujan  Basnet ")).toBe("SUJAN BASNET");
        expect(nameKey("SUJAN BASNET.")).toBe("SUJAN BASNET");
        expect(nameKey("Waldo Dynasty Entertainment Pvt. Ltd.")).toBe("WALDO DYNASTY ENTERTAINMENT PVT LTD");
    });
    it("keeps the typed form for display", () => {
        expect(cleanName("  Sujan   Basnet ")).toBe("Sujan Basnet");
    });
});

describe("looksAlike", () => {
    it("matches typos and abbreviations", () => {
        expect(looksAlike("SUJAN BASNET", "SUJAN BASENT")).toBe(true);
        expect(looksAlike("SUJAN B", "SUJAN BASNET")).toBe(true);
        expect(looksAlike("Ram Travels", "RAM TRAVEL")).toBe(true);
    });
    it("does not match different people", () => {
        expect(looksAlike("SUJAN BASNET", "SUJAN THAPA")).toBe(false);
        expect(looksAlike("RAM", "HARI")).toBe(false);
        expect(looksAlike("SITA K", "GITA K")).toBe(false);
    });
});

describe("createNameResolver", () => {
    const partners = [
        { id: "a", name: "SUJAN BASNET", type: C, createdAt: d(1) },
        { id: "b", name: "Sujan Basnet", type: C, createdAt: d(5) },
        { id: "s", name: "Sumitra Travels", type: S, createdAt: d(1) },
    ];
    const resolve = createNameResolver(partners, [{ type: C, aliasKey: "SUJAN B", partnerId: "a" }]);

    it("maps spelling variants to the oldest existing partner", () => {
        expect(resolve(C, "sujan basnet ")).toBe("SUJAN BASNET");
    });
    it("uses confirmed aliases", () => {
        expect(resolve(C, "Sujan B.")).toBe("SUJAN BASNET");
    });
    it("keeps types separate and new names as typed", () => {
        expect(resolve(C, "Sumitra Travels")).toBe("Sumitra Travels");
        expect(resolve(S, "SUMITRA  TRAVELS")).toBe("Sumitra Travels");
        expect(resolve(C, " New  Customer ")).toBe("New Customer");
    });
});

describe("findLookAlikePartners", () => {
    it("proposes the newer, less-used partner as the duplicate", () => {
        const out = findLookAlikePartners(
            [
                { id: "old", name: "SUJAN BASNET", type: C, createdAt: d(1), usage: 10 },
                { id: "new", name: "Sujan B", type: C, createdAt: d(9), usage: 1 },
                { id: "sup", name: "Sujan B", type: S, createdAt: d(9), usage: 1 },
            ],
            new Set()
        );
        expect(out).toEqual([
            { type: C, name: "Sujan B", nameKey: "SUJAN B", duplicatePartnerId: "new", suggestedPartnerId: "old" },
        ]);
    });
    it("skips names the owner already decided on", () => {
        const out = findLookAlikePartners(
            [
                { id: "old", name: "SUJAN BASNET", type: C, createdAt: d(1) },
                { id: "new", name: "Sujan B", type: C, createdAt: d(9) },
            ],
            new Set([`${C}|SUJAN B`])
        );
        expect(out).toEqual([]);
    });
});
