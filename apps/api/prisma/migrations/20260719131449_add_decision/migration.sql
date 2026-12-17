-- AlterTable
ALTER TABLE "trade" ADD COLUMN     "decisionId" TEXT;

-- CreateTable
CREATE TABLE "decision" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "canonicalSymbol" TEXT NOT NULL,
    "direction" "TradeDirection" NOT NULL,
    "anchorOpenedAtUtc" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "decision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "decision_key_key" ON "decision"("key");

-- CreateIndex
CREATE INDEX "decision_anchorOpenedAtUtc_idx" ON "decision"("anchorOpenedAtUtc");

-- CreateIndex
CREATE INDEX "trade_decisionId_idx" ON "trade"("decisionId");

-- AddForeignKey
ALTER TABLE "trade" ADD CONSTRAINT "trade_decisionId_fkey" FOREIGN KEY ("decisionId") REFERENCES "decision"("id") ON DELETE SET NULL ON UPDATE CASCADE;
