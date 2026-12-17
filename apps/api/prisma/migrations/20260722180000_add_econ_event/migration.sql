-- Economic-calendar events (roadmap §4.3), scraped from the free FinancialJuice feed
-- via an anonymous token (no subscription, no cookie). Filtered on ingest to the
-- trader's countries × importance {high, medium}. `dedupKey` drives upsert so a later
-- revision updates the row in place rather than duplicating it.
-- CreateTable
CREATE TABLE "econ_event" (
    "id" TEXT NOT NULL,
    "dedupKey" TEXT NOT NULL,
    "extId" TEXT,
    "realDateUtc" TIMESTAMPTZ(3) NOT NULL,
    "tradingDate" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "importance" TEXT NOT NULL,
    "typeId" INTEGER NOT NULL DEFAULT 0,
    "title" TEXT NOT NULL,
    "forecast" TEXT,
    "previous" TEXT,
    "actual" TEXT,
    "revision" TEXT,
    "syncedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "econ_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "econ_event_dedupKey_key" ON "econ_event"("dedupKey");

-- CreateIndex
CREATE INDEX "econ_event_tradingDate_idx" ON "econ_event"("tradingDate");

-- CreateIndex
CREATE INDEX "econ_event_realDateUtc_idx" ON "econ_event"("realDateUtc");
