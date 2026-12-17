-- CreateEnum
CREATE TYPE "CockpitAlertType" AS ENUM ('revenge', 'cooldown_violation', 'size_escalation', 'consecutive_losses', 'approaching_stop', 'daily_stop', 'overtrading');

-- CreateEnum
CREATE TYPE "CockpitAlertSeverity" AS ENUM ('info', 'warning', 'critical');

-- AlterTable
ALTER TABLE "account" ADD COLUMN     "cockpitAlertsMuted" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "dailyMaxLossUsd" DECIMAL(18,2);

-- AlterTable
ALTER TABLE "trade" ADD COLUMN     "reviewedAt" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "day_plan" (
    "tradingDate" TEXT NOT NULL,
    "bias" TEXT,
    "keyLevels" TEXT,
    "maxTrades" INTEGER,
    "focusNotes" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "day_plan_pkey" PRIMARY KEY ("tradingDate")
);

-- CreateTable
CREATE TABLE "cockpit_alert" (
    "id" TEXT NOT NULL,
    "tradingDate" TEXT NOT NULL,
    "accountId" TEXT,
    "type" "CockpitAlertType" NOT NULL,
    "severity" "CockpitAlertSeverity" NOT NULL,
    "message" JSONB NOT NULL,
    "tradeId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedAt" TIMESTAMPTZ(3),

    CONSTRAINT "cockpit_alert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cockpit_alert_tradingDate_createdAt_idx" ON "cockpit_alert"("tradingDate", "createdAt");

-- CreateIndex
CREATE INDEX "cockpit_alert_accountId_idx" ON "cockpit_alert"("accountId");

-- CreateIndex
CREATE INDEX "cockpit_alert_tradeId_idx" ON "cockpit_alert"("tradeId");

-- AddForeignKey
ALTER TABLE "cockpit_alert" ADD CONSTRAINT "cockpit_alert_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cockpit_alert" ADD CONSTRAINT "cockpit_alert_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "trade"("id") ON DELETE SET NULL ON UPDATE CASCADE;
