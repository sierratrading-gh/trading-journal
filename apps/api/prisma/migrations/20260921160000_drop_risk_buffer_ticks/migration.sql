-- Drop the MAE buffer knob: the R estimator no longer models an implicit stop from the
-- trade's own excursion.
--
-- The MAE model ("worst heat + buffer, capped at the symbol's reference risk") was
-- outcome-correlated in both directions. The cap stopped losing trades pinning at ~-1R,
-- but a winner that goes your way immediately has almost no heat, so its denominator
-- collapsed to the buffer alone and its R ballooned — measured on this data, the average
-- winner was overstated 2.3x while losers were ~unchanged, enough to make a -$1,060 day
-- report +60R. The denominator is now the symbol's reference risk x size, which depends
-- on nothing the trade did. `referenceRiskTicks` survives; the buffer has no meaning.

-- AlterTable
ALTER TABLE "instrument" DROP COLUMN "estimatedRiskBufferTicks";

-- The global `risk.bufferTicks` setting goes the same way. The settings row is JSON and
-- merged through mergeRiskSettings() on read, which drops unknown keys, so a stale
-- bufferTicks in a stored override is already inert — but strip it for cleanliness.
UPDATE "app_setting" SET "value" = "value" - 'bufferTicks' WHERE "key" = 'risk';
