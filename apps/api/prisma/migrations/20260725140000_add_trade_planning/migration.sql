-- Planned vs unplanned (impulsive) entry — a per-trade user toggle; null = unset.
CREATE TYPE "TradePlanning" AS ENUM ('planned', 'unplanned');

ALTER TABLE "trade" ADD COLUMN "planning" "TradePlanning";
