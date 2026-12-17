-- Conviction at entry — a per-trade user rating 1 (least) … 5 (most confident); null = not rated.
ALTER TABLE "trade" ADD COLUMN "confidence" SMALLINT;

ALTER TABLE "trade" ADD CONSTRAINT "trade_confidence_range" CHECK ("confidence" BETWEEN 1 AND 5);
