-- CreateTable
CREATE TABLE "readiness_check" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "readiness_check_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "day_readiness_check" (
    "tradingDate" TEXT NOT NULL,
    "checkId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "day_readiness_check_pkey" PRIMARY KEY ("tradingDate","checkId")
);

-- CreateIndex
CREATE INDEX "day_readiness_check_checkId_idx" ON "day_readiness_check"("checkId");

-- AddForeignKey
ALTER TABLE "day_readiness_check" ADD CONSTRAINT "day_readiness_check_checkId_fkey" FOREIGN KEY ("checkId") REFERENCES "readiness_check"("id") ON DELETE CASCADE ON UPDATE CASCADE;
