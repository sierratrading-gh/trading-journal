-- Holding-time excursion curve (roadmap §4.8), powering the per-setup E-ratio curve.
-- JSON array of { h: horizonSec, mfe, mae } stored per-contract (÷ peak size) in raw
-- points — only horizons the hold reached are stored; NULL when no market data. Anchored
-- like the other excursion fields (written by the recompute pass, not reconstruction).
ALTER TABLE "trade" ADD COLUMN "excursionCurve" JSONB;
