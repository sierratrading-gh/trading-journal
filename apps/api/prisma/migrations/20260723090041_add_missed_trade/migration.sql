-- CreateTable
CREATE TABLE "missed_trade" (
    "id" TEXT NOT NULL,
    "tradingDate" TEXT NOT NULL,
    "symbolRoot" TEXT NOT NULL,
    "direction" "TradeDirection" NOT NULL,
    "occurredAtUtc" TIMESTAMPTZ(3),
    "reason" TEXT,
    "hesitationPoints" DECIMAL(18,8),
    "hesitationUsd" DECIMAL(18,2),
    "scoredAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "missed_trade_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "missed_trade_tradingDate_idx" ON "missed_trade"("tradingDate");
