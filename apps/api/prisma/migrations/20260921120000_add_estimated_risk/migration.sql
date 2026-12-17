-- R-estimation layer for trades with no resting stop (mental-stop style, roadmap §3.1).
-- The estimate models the implicit stop as "worst heat the trade sat through + a buffer",
-- capped at the risk the trader demonstrably takes on that symbol. Without the cap a
-- loser's denominator scales with its own loss and R collapses to ~-1R for every losing
-- trade, hiding exactly the blow-ups a journal exists to surface.

-- A fourth risk source, kept distinct so a modelled denominator is never mistaken for
-- evidence of a real stop in any query or view.
ALTER TYPE "RiskSource" ADD VALUE 'estimated';

-- AlterTable
-- estimatedRiskBufferTicks: ticks past MAE where the implicit stop is assumed to have
-- sat. NULL => the global risk.bufferTicks applies.
-- referenceRiskTicks: this symbol's reference risk per contract (the cap). NULL => derive
-- it from the median of the trader's own stop-attributed trades on this symbol.
ALTER TABLE "instrument" ADD COLUMN "estimatedRiskBufferTicks" INTEGER;
ALTER TABLE "instrument" ADD COLUMN "referenceRiskTicks" INTEGER;
