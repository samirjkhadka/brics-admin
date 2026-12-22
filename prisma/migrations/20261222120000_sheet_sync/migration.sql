-- CreateEnum
CREATE TYPE "BillSource" AS ENUM ('APP', 'SHEET');

-- CreateEnum
CREATE TYPE "SyncTrigger" AS ENUM ('MANUAL', 'SCHEDULED');

-- CreateEnum
CREATE TYPE "SyncStatus" AS ENUM ('RUNNING', 'SUCCESS', 'FAILED');

-- CreateEnum
CREATE TYPE "SyncIssueLevel" AS ENUM ('ERROR', 'WARNING');

-- CreateEnum
CREATE TYPE "NameReviewStatus" AS ENUM ('PENDING', 'SAME', 'DIFFERENT');

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "inputVatAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "purchaseBillDone" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "removedFromSheet" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sheetRow" INTEGER,
ADD COLUMN     "sheetRowHash" TEXT,
ADD COLUMN     "sheetSyncedAt" TIMESTAMP(3),
ADD COLUMN     "sheetTab" TEXT,
ADD COLUMN     "source" "BillSource" NOT NULL DEFAULT 'APP';

-- CreateTable
CREATE TABLE "PartnerAlias" (
    "id" TEXT NOT NULL,
    "type" "PartnerType" NOT NULL,
    "aliasKey" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerAlias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerNameReview" (
    "id" TEXT NOT NULL,
    "type" "PartnerType" NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "suggestedPartnerId" TEXT NOT NULL,
    "status" "NameReviewStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "decidedBy" TEXT,

    CONSTRAINT "PartnerNameReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SheetSyncRun" (
    "id" TEXT NOT NULL,
    "trigger" "SyncTrigger" NOT NULL,
    "status" "SyncStatus" NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "userName" TEXT,
    "tabsRead" INTEGER NOT NULL DEFAULT 0,
    "rowsRead" INTEGER NOT NULL DEFAULT 0,
    "created" INTEGER NOT NULL DEFAULT 0,
    "updated" INTEGER NOT NULL DEFAULT 0,
    "removed" INTEGER NOT NULL DEFAULT 0,
    "restored" INTEGER NOT NULL DEFAULT 0,
    "unchanged" INTEGER NOT NULL DEFAULT 0,
    "errorCount" INTEGER NOT NULL DEFAULT 0,
    "warningCount" INTEGER NOT NULL DEFAULT 0,
    "sheetTotal" DECIMAL(14,2),
    "appTotal" DECIMAL(14,2),
    "message" TEXT,

    CONSTRAINT "SheetSyncRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SheetSyncIssue" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "level" "SyncIssueLevel" NOT NULL,
    "tab" TEXT,
    "row" INTEGER,
    "billNo" TEXT,
    "message" TEXT NOT NULL,

    CONSTRAINT "SheetSyncIssue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PartnerAlias_type_aliasKey_key" ON "PartnerAlias"("type", "aliasKey");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerNameReview_type_nameKey_key" ON "PartnerNameReview"("type", "nameKey");

-- CreateIndex
CREATE INDEX "SheetSyncRun_startedAt_idx" ON "SheetSyncRun"("startedAt");

-- CreateIndex
CREATE INDEX "SheetSyncIssue_runId_idx" ON "SheetSyncIssue"("runId");

-- AddForeignKey
ALTER TABLE "PartnerAlias" ADD CONSTRAINT "PartnerAlias_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerNameReview" ADD CONSTRAINT "PartnerNameReview_suggestedPartnerId_fkey" FOREIGN KEY ("suggestedPartnerId") REFERENCES "Partner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SheetSyncIssue" ADD CONSTRAINT "SheetSyncIssue_runId_fkey" FOREIGN KEY ("runId") REFERENCES "SheetSyncRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- At most one sync runs at a time: a second RUNNING row is rejected by the database.
-- (Partial index: not expressible in schema.prisma, so it lives only in this migration.)
CREATE UNIQUE INDEX "SheetSyncRun_one_running_key" ON "SheetSyncRun"("status") WHERE "status" = 'RUNNING';
