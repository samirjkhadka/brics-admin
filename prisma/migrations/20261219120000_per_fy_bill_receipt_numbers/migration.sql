-- Bill and receipt numbers become unique per fiscal year instead of forever,
-- so the sheet's "001" can restart each year and receipts can match the paper pad.

-- 1. Every bill must belong to a fiscal year. Attach any legacy bill without one
--    to the fiscal year its sales date falls in.
UPDATE "Transaction" t
SET "fiscalYearId" = fy."id"
FROM "FinancialYear" fy
WHERE t."fiscalYearId" IS NULL
  AND t."salesDate" >= fy."startDateAD"
  AND t."salesDate" <= fy."endDateAD";

DO $$
DECLARE orphan_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO orphan_count FROM "Transaction" WHERE "fiscalYearId" IS NULL;
  IF orphan_count > 0 THEN
    RAISE EXCEPTION '% bill(s) have no fiscal year for their sales date. Run "npm run db:bootstrap-fy" first, then re-run the migration.', orphan_count;
  END IF;
END $$;

ALTER TABLE "Transaction" ALTER COLUMN "fiscalYearId" SET NOT NULL;

ALTER TABLE "Transaction" DROP CONSTRAINT IF EXISTS "Transaction_fiscalYearId_fkey";
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_fiscalYearId_fkey"
  FOREIGN KEY ("fiscalYearId") REFERENCES "FinancialYear"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 2. Sales bill number: unique within a fiscal year.
DROP INDEX IF EXISTS "Transaction_salesBillNo_key";
CREATE UNIQUE INDEX "Transaction_fiscalYearId_salesBillNo_key" ON "Transaction"("fiscalYearId", "salesBillNo");

-- 3. Receipt number: unique within a fiscal year.
DROP INDEX IF EXISTS "PaymentReceipt_receiptNo_key";
CREATE UNIQUE INDEX "PaymentReceipt_fiscalYearId_receiptNo_key" ON "PaymentReceipt"("fiscalYearId", "receiptNo");

-- 4. Receipt numbers in plain pad style (012) by default. Open years still on the
--    old default switch over; a year with a custom format keeps it.
ALTER TABLE "FinancialYear" ALTER COLUMN "receiptNoFormat" SET DEFAULT '{seq:3}';
UPDATE "FinancialYear"
SET "receiptNoFormat" = '{seq:3}'
WHERE "status" = 'OPEN' AND "receiptNoFormat" = 'R-{year}-{seq:3}';
