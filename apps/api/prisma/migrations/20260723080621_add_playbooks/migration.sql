-- CreateEnum
CREATE TYPE "AutoCheckKey" AS ENUM ('stop_respected', 'no_revenge', 'cooldown_respected', 'no_size_escalation', 'no_violation', 'within_session');

-- CreateEnum
CREATE TYPE "RuleCheckStatus" AS ENUM ('followed', 'broken', 'na');

-- AlterTable
ALTER TABLE "trade" ADD COLUMN     "playbookId" TEXT;

-- CreateTable
CREATE TABLE "playbook" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT,
    "description" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "playbook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "playbook_rule" (
    "id" TEXT NOT NULL,
    "playbookId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "autoCheckKey" "AutoCheckKey",
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "playbook_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trade_rule_check" (
    "tradeId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "status" "RuleCheckStatus" NOT NULL,
    "auto" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trade_rule_check_pkey" PRIMARY KEY ("tradeId","ruleId")
);

-- CreateIndex
CREATE UNIQUE INDEX "playbook_name_key" ON "playbook"("name");

-- CreateIndex
CREATE INDEX "playbook_rule_playbookId_idx" ON "playbook_rule"("playbookId");

-- CreateIndex
CREATE INDEX "trade_rule_check_ruleId_idx" ON "trade_rule_check"("ruleId");

-- CreateIndex
CREATE INDEX "trade_playbookId_idx" ON "trade"("playbookId");

-- AddForeignKey
ALTER TABLE "trade" ADD CONSTRAINT "trade_playbookId_fkey" FOREIGN KEY ("playbookId") REFERENCES "playbook"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "playbook_rule" ADD CONSTRAINT "playbook_rule_playbookId_fkey" FOREIGN KEY ("playbookId") REFERENCES "playbook"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_rule_check" ADD CONSTRAINT "trade_rule_check_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "trade"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_rule_check" ADD CONSTRAINT "trade_rule_check_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "playbook_rule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
