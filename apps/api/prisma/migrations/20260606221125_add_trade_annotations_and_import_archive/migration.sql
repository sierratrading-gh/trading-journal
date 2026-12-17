-- CreateEnum
CREATE TYPE "TagType" AS ENUM ('strategy', 'emotion');

-- AlterTable
ALTER TABLE "import_batch" ADD COLUMN     "archivePath" TEXT,
ADD COLUMN     "fileHash" TEXT,
ADD COLUMN     "fileSizeBytes" INTEGER;

-- CreateTable
CREATE TABLE "tag" (
    "id" TEXT NOT NULL,
    "type" "TagType" NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trade_tag" (
    "tradeId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trade_tag_pkey" PRIMARY KEY ("tradeId","tagId")
);

-- CreateTable
CREATE TABLE "trade_note" (
    "id" TEXT NOT NULL,
    "tradeId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "trade_note_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trade_screenshot" (
    "id" TEXT NOT NULL,
    "tradeId" TEXT NOT NULL,
    "filePath" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "caption" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trade_screenshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tag_type_idx" ON "tag"("type");

-- CreateIndex
CREATE UNIQUE INDEX "tag_type_name_key" ON "tag"("type", "name");

-- CreateIndex
CREATE INDEX "trade_tag_tagId_idx" ON "trade_tag"("tagId");

-- CreateIndex
CREATE INDEX "trade_note_tradeId_idx" ON "trade_note"("tradeId");

-- CreateIndex
CREATE INDEX "trade_screenshot_tradeId_idx" ON "trade_screenshot"("tradeId");

-- AddForeignKey
ALTER TABLE "trade_tag" ADD CONSTRAINT "trade_tag_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "trade"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_tag" ADD CONSTRAINT "trade_tag_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "tag"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_note" ADD CONSTRAINT "trade_note_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "trade"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_screenshot" ADD CONSTRAINT "trade_screenshot_tradeId_fkey" FOREIGN KEY ("tradeId") REFERENCES "trade"("id") ON DELETE CASCADE ON UPDATE CASCADE;
