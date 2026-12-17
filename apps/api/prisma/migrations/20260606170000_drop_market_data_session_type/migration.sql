-- Market data is always the full Globex session now; drop the RTH/Full distinction.
-- Dropping the column also removes the old composite unique index that referenced it.
ALTER TABLE "market_data_file" DROP COLUMN "sessionType";
CREATE UNIQUE INDEX "market_data_file_contractSymbol_tradingDate_resolution_key" ON "market_data_file"("contractSymbol", "tradingDate", "resolution");
DROP TYPE "SessionType";
