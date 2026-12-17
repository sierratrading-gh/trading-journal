-- AlterTable: mark same-day bars sourced from a SierraChart .scid file so they
-- can later be upgraded to authoritative Databento data.
ALTER TABLE "market_data_file" ADD COLUMN "provisional" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable: canonical contract -> SierraChart .scid file + price divisor.
CREATE TABLE "scid_contract_map" (
    "canonicalSymbol" TEXT NOT NULL,
    "scidFilename" TEXT NOT NULL,
    "priceScale" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "scid_contract_map_pkey" PRIMARY KEY ("canonicalSymbol")
);
