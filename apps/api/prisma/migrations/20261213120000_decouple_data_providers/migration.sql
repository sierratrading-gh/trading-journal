-- Decouple market-data and trade-activity providers from Core:
-- 1. Drop SierraChart-specific tables (scid_contract_map, scid_data_symbol_map) and the
--    in-process file-tailer cursor table (ingest_cursor).
-- 2. Remove the obsolete `marketDataSource` app_setting row.
-- 3. Collapse `market_data_file` uniqueness to one canonical row per (contractSymbol, tradingDate),
--    keeping the highest-priority row (ready > pending > gap > failed, non-provisional first,
--    finest resolution first) if multiple resolutions existed.

DROP TABLE IF EXISTS "scid_contract_map";
DROP TABLE IF EXISTS "scid_data_symbol_map";
DROP TABLE IF EXISTS "ingest_cursor";

DELETE FROM "app_setting" WHERE "key" = 'marketDataSource';

DELETE FROM "market_data_file" a
USING "market_data_file" b
WHERE a."contractSymbol" = b."contractSymbol"
  AND a."tradingDate" = b."tradingDate"
  AND a."id" <> b."id"
  AND (
    (CASE WHEN b."status" = 'ready' THEN 0 WHEN b."status" = 'pending' THEN 1 ELSE 2 END,
     CASE WHEN b."provisional" = false THEN 0 ELSE 1 END,
     CASE WHEN b."resolution" = '1s' THEN 0 WHEN b."resolution" = '5s' THEN 1 ELSE 2 END,
     b."id")
    <
    (CASE WHEN a."status" = 'ready' THEN 0 WHEN a."status" = 'pending' THEN 1 ELSE 2 END,
     CASE WHEN a."provisional" = false THEN 0 ELSE 1 END,
     CASE WHEN a."resolution" = '1s' THEN 0 WHEN a."resolution" = '5s' THEN 1 ELSE 2 END,
     a."id")
  );

DROP INDEX IF EXISTS "market_data_file_contractSymbol_tradingDate_resolution_key";

ALTER TABLE "market_data_file"
  ALTER COLUMN "provider" SET DEFAULT 'pending',
  ALTER COLUMN "dataset" SET DEFAULT '';

CREATE UNIQUE INDEX "market_data_file_contractSymbol_tradingDate_key"
  ON "market_data_file"("contractSymbol", "tradingDate");
