-- AlterTable
ALTER TABLE "import_batch" ADD COLUMN     "sourceKey" TEXT;

-- AlterTable
ALTER TABLE "trade" ADD COLUMN     "openQty" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "ingest_cursor" (
    "sourceKey" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "offset" INTEGER NOT NULL DEFAULT 0,
    "lastSize" INTEGER NOT NULL DEFAULT 0,
    "emittedCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "ingest_cursor_pkey" PRIMARY KEY ("sourceKey")
);

-- CreateIndex
CREATE UNIQUE INDEX "import_batch_sourceKey_key" ON "import_batch"("sourceKey");
