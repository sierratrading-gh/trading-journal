-- CreateTable
CREATE TABLE "day_note" (
    "id" TEXT NOT NULL,
    "tradingDate" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "day_note_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "day_note_tradingDate_idx" ON "day_note"("tradingDate");
