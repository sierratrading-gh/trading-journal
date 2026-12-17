-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Side" AS ENUM ('buy', 'sell');

-- CreateEnum
CREATE TYPE "TradeDirection" AS ENUM ('long', 'short');

-- CreateEnum
CREATE TYPE "TradeStatus" AS ENUM ('open', 'closed');

-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('pending', 'processing', 'ready', 'failed');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('queued', 'running', 'completed', 'failed');

-- CreateEnum
CREATE TYPE "JobType" AS ENUM ('import', 'market_data_fetch', 'reconstruct');

-- CreateEnum
CREATE TYPE "MarketDataStatus" AS ENUM ('pending', 'ready', 'failed', 'gap');

-- CreateEnum
CREATE TYPE "SessionType" AS ENUM ('rth', 'full');

-- CreateTable
CREATE TABLE "account" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "sourceLabel" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "instrument" (
    "id" TEXT NOT NULL,
    "symbolRoot" TEXT NOT NULL,
    "databentoDataset" TEXT NOT NULL,
    "pointValue" DECIMAL(12,4) NOT NULL,
    "tickSize" DECIMAL(12,8) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "description" TEXT,

    CONSTRAINT "instrument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_batch" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'sierra_csv',
    "originalFilename" TEXT NOT NULL,
    "importedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "status" "ImportStatus" NOT NULL DEFAULT 'pending',
    "notes" TEXT,
    "resultMessage" JSONB,
    "jobId" TEXT,

    CONSTRAINT "import_batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "execution" (
    "id" TEXT NOT NULL,
    "importBatchId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "instrumentId" TEXT NOT NULL,
    "contractSymbol" TEXT NOT NULL,
    "side" "Side" NOT NULL,
    "qty" INTEGER NOT NULL,
    "price" DECIMAL(18,8) NOT NULL,
    "execTimeUtc" TIMESTAMPTZ(3) NOT NULL,
    "commission" DECIMAL(18,2),
    "fees" DECIMAL(18,2),
    "externalId" TEXT,
    "dedupKey" TEXT NOT NULL,
    "seq" INTEGER NOT NULL DEFAULT 0,
    "rawRow" JSONB NOT NULL,

    CONSTRAINT "execution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trade" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "instrumentId" TEXT NOT NULL,
    "contractSymbol" TEXT NOT NULL,
    "direction" "TradeDirection" NOT NULL,
    "status" "TradeStatus" NOT NULL,
    "openedAtUtc" TIMESTAMPTZ(3) NOT NULL,
    "closedAtUtc" TIMESTAMPTZ(3),
    "qtyTotal" INTEGER NOT NULL,
    "avgEntry" DECIMAL(18,8) NOT NULL,
    "avgExit" DECIMAL(18,8),
    "pnlPoints" DECIMAL(18,8),
    "pnlTicks" DECIMAL(18,8),
    "grossPnl" DECIMAL(18,2),
    "netPnl" DECIMAL(18,2),
    "hasCommissionData" BOOLEAN NOT NULL DEFAULT false,
    "totalCommission" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "totalFees" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "durationSec" INTEGER,
    "flipped" BOOLEAN NOT NULL DEFAULT false,
    "numExecutions" INTEGER NOT NULL,
    "numEntries" INTEGER NOT NULL,
    "numExits" INTEGER NOT NULL,
    "mfePoints" DECIMAL(18,8),
    "maePoints" DECIMAL(18,8),
    "mfeUsd" DECIMAL(18,2),
    "maeUsd" DECIMAL(18,2),
    "mfeEfficiency" DECIMAL(8,6),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trade_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trade_execution" (
    "tradeId" TEXT NOT NULL,
    "executionId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,

    CONSTRAINT "trade_execution_pkey" PRIMARY KEY ("tradeId","executionId")
);

-- CreateTable
CREATE TABLE "market_data_file" (
    "id" TEXT NOT NULL,
    "contractSymbol" TEXT NOT NULL,
    "tradingDate" TEXT NOT NULL,
    "sessionType" "SessionType" NOT NULL,
    "resolution" TEXT NOT NULL DEFAULT '1s',
    "provider" TEXT NOT NULL DEFAULT 'databento',
    "dataset" TEXT NOT NULL DEFAULT 'GLBX.MDP3',
    "filePath" TEXT,
    "rowCount" INTEGER,
    "status" "MarketDataStatus" NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "fetchedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "market_data_file_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_setting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,

    CONSTRAINT "app_setting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "job" (
    "id" TEXT NOT NULL,
    "type" "JobType" NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'queued',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "payload" JSONB,
    "error" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "job_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "account_identifier_key" ON "account"("identifier");

-- CreateIndex
CREATE UNIQUE INDEX "instrument_symbolRoot_key" ON "instrument"("symbolRoot");

-- CreateIndex
CREATE UNIQUE INDEX "import_batch_jobId_key" ON "import_batch"("jobId");

-- CreateIndex
CREATE INDEX "import_batch_importedAt_idx" ON "import_batch"("importedAt");

-- CreateIndex
CREATE INDEX "execution_accountId_execTimeUtc_idx" ON "execution"("accountId", "execTimeUtc");

-- CreateIndex
CREATE INDEX "execution_importBatchId_idx" ON "execution"("importBatchId");

-- CreateIndex
CREATE INDEX "execution_contractSymbol_idx" ON "execution"("contractSymbol");

-- CreateIndex
CREATE UNIQUE INDEX "execution_accountId_dedupKey_key" ON "execution"("accountId", "dedupKey");

-- CreateIndex
CREATE UNIQUE INDEX "trade_key_key" ON "trade"("key");

-- CreateIndex
CREATE INDEX "trade_accountId_openedAtUtc_idx" ON "trade"("accountId", "openedAtUtc");

-- CreateIndex
CREATE INDEX "trade_contractSymbol_idx" ON "trade"("contractSymbol");

-- CreateIndex
CREATE INDEX "trade_instrumentId_idx" ON "trade"("instrumentId");

-- CreateIndex
CREATE INDEX "trade_execution_executionId_idx" ON "trade_execution"("executionId");

-- CreateIndex
CREATE INDEX "market_data_file_contractSymbol_tradingDate_idx" ON "market_data_file"("contractSymbol", "tradingDate");

-- CreateIndex
CREATE UNIQUE INDEX "market_data_file_contractSymbol_tradingDate_sessionType_res_key" ON "market_data_file"("contractSymbol", "tradingDate", "sessionType", "resolution");

-- CreateIndex
CREATE INDEX "job_status_idx" ON "job"("status");

-- AddForeignKey
ALTER TABLE "import_batch" ADD CONSTRAINT "import_batch_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution" ADD CONSTRAINT "execution_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "import_batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution" ADD CONSTRAINT "execution_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution" ADD CONSTRAINT "execution_instrumentId_fkey" FOREIGN KEY ("instrumentId") REFERENCES "instrument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade" ADD CONSTRAINT "trade_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade" ADD CONSTRAINT "trade_instrumentId_fkey" FOREIGN KEY ("instrumentId") REFERENCES "instrument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_execution" ADD CONSTRAINT "trade_execution_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "trade"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_execution" ADD CONSTRAINT "trade_execution_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "execution"("id") ON DELETE CASCADE ON UPDATE CASCADE;

