-- CreateTable
CREATE TABLE "order_event" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "contractSymbol" TEXT NOT NULL,
    "internalOrderId" TEXT,
    "serviceOrderId" TEXT,
    "clientOrderId" TEXT,
    "linkedServiceOrderId" TEXT,
    "fillExecutionId" TEXT,
    "orderType" TEXT,
    "side" "Side",
    "qty" INTEGER,
    "filledQty" INTEGER,
    "price" DECIMAL(18,8),
    "price2" DECIMAL(18,8),
    "fillPrice" DECIMAL(18,8),
    "statusCode" INTEGER,
    "status" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "note" TEXT,
    "positionQty" INTEGER,
    "eventTimeUtc" TIMESTAMPTZ(3) NOT NULL,
    "transTimeUtc" TIMESTAMPTZ(3),
    "seq" INTEGER NOT NULL DEFAULT 0,
    "dedupKey" TEXT NOT NULL,
    "rawTags" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "order_event_accountId_internalOrderId_idx" ON "order_event"("accountId", "internalOrderId");

-- CreateIndex
CREATE INDEX "order_event_accountId_serviceOrderId_idx" ON "order_event"("accountId", "serviceOrderId");

-- CreateIndex
CREATE INDEX "order_event_accountId_eventTimeUtc_idx" ON "order_event"("accountId", "eventTimeUtc");

-- CreateIndex
CREATE UNIQUE INDEX "order_event_accountId_dedupKey_key" ON "order_event"("accountId", "dedupKey");

-- AddForeignKey
ALTER TABLE "order_event" ADD CONSTRAINT "order_event_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
