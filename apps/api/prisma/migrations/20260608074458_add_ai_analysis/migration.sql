-- CreateEnum
CREATE TYPE "AiScopeType" AS ENUM ('trade', 'day', 'account', 'report');

-- CreateTable
CREATE TABLE "ai_analysis" (
    "id" TEXT NOT NULL,
    "scopeType" "AiScopeType" NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "sections" JSONB NOT NULL,
    "topPriority" TEXT,
    "tokensIn" INTEGER,
    "tokensOut" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "tradeId" TEXT,

    CONSTRAINT "ai_analysis_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_analysis_scopeType_scopeKey_createdAt_idx" ON "ai_analysis"("scopeType", "scopeKey", "createdAt");

-- CreateIndex
CREATE INDEX "ai_analysis_tradeId_idx" ON "ai_analysis"("tradeId");

-- AddForeignKey
ALTER TABLE "ai_analysis" ADD CONSTRAINT "ai_analysis_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "trade"("id") ON DELETE CASCADE ON UPDATE CASCADE;
