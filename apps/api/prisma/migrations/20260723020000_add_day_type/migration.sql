-- Per-session day-type classification (roadmap §4.3, half 2). One row per ET trading
-- day: structure (trend/range/chop), vol regime, gap class + raw metrics from the
-- pure classifyDayType engine, plus folded-in econ-event counts/flags. `trueRange` is
-- stored so the next day's ATR history builds incrementally.
-- CreateTable
CREATE TABLE "day_type" (
    "tradingDate" TEXT NOT NULL,
    "contract" TEXT NOT NULL,
    "open" DECIMAL(18,8) NOT NULL,
    "high" DECIMAL(18,8) NOT NULL,
    "low" DECIMAL(18,8) NOT NULL,
    "close" DECIMAL(18,8) NOT NULL,
    "priorClose" DECIMAL(18,8),
    "rangePoints" DECIMAL(18,8) NOT NULL,
    "netMovePoints" DECIMAL(18,8) NOT NULL,
    "trueRange" DECIMAL(18,8) NOT NULL,
    "closeLocation" DOUBLE PRECISION NOT NULL,
    "efficiencyRatio" DOUBLE PRECISION NOT NULL,
    "structure" TEXT NOT NULL,
    "volRegime" TEXT,
    "atrPercentile" DOUBLE PRECISION,
    "gapPoints" DECIMAL(18,8),
    "gapAtr" DOUBLE PRECISION,
    "gapClass" TEXT,
    "econHigh" INTEGER NOT NULL DEFAULT 0,
    "econMed" INTEGER NOT NULL DEFAULT 0,
    "econFlags" TEXT[],
    "computedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "day_type_pkey" PRIMARY KEY ("tradingDate")
);

-- CreateIndex
CREATE INDEX "day_type_structure_idx" ON "day_type"("structure");
