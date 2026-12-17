-- CreateTable: traded contract ROOT -> data-symbol ROOT. SierraChart charts can use
-- one symbol for DATA and another for TRADING (e.g. download NQ data, execute MNQ),
-- so the .scid file exists only under the data symbol. This root-level map lets the
-- .scid resolver fall back to the data symbol's file for the traded micro.
CREATE TABLE "scid_data_symbol_map" (
    "tradeRoot" TEXT NOT NULL,
    "dataRoot" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "scid_data_symbol_map_pkey" PRIMARY KEY ("tradeRoot")
);
