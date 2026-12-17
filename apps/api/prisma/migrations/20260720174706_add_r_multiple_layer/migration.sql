-- CreateEnum
CREATE TYPE "RiskSource" AS ENUM ('bracket', 'inferred', 'manual');

-- CreateEnum
CREATE TYPE "ExitType" AS ENUM ('stop_out', 'target', 'manual');

-- AlterTable
ALTER TABLE "trade" ADD COLUMN     "exitType" "ExitType",
ADD COLUMN     "initialRiskPoints" DECIMAL(18,8),
ADD COLUMN     "initialRiskUsd" DECIMAL(18,2),
ADD COLUMN     "initialStopPrice" DECIMAL(18,8),
ADD COLUMN     "initialTargetPrice" DECIMAL(18,8),
ADD COLUMN     "manualStopPrice" DECIMAL(18,8),
ADD COLUMN     "manualTargetPrice" DECIMAL(18,8),
ADD COLUMN     "maxRiskPoints" DECIMAL(18,8),
ADD COLUMN     "rMultiple" DECIMAL(10,4),
ADD COLUMN     "riskSource" "RiskSource",
ADD COLUMN     "stopWidened" BOOLEAN NOT NULL DEFAULT false;
