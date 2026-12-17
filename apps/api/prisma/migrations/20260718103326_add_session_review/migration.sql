-- AlterEnum
ALTER TYPE "TagType" ADD VALUE 'session';

-- CreateTable
CREATE TABLE "session_review" (
    "tradingDate" TEXT NOT NULL,
    "reflection" TEXT,
    "wentWell" TEXT,
    "toImprove" TEXT,
    "followedPlan" TEXT,
    "grade" TEXT,
    "carryForward" TEXT,
    "closedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "session_review_pkey" PRIMARY KEY ("tradingDate")
);

-- CreateTable
CREATE TABLE "session_tag" (
    "tradingDate" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "session_tag_pkey" PRIMARY KEY ("tradingDate","tagId")
);

-- CreateIndex
CREATE INDEX "session_tag_tagId_idx" ON "session_tag"("tagId");

-- AddForeignKey
ALTER TABLE "session_tag" ADD CONSTRAINT "session_tag_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "tag"("id") ON DELETE CASCADE ON UPDATE CASCADE;
