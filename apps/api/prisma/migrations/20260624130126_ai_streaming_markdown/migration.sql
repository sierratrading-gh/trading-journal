-- AlterTable
ALTER TABLE "ai_analysis" ADD COLUMN     "content" TEXT,
ADD COLUMN     "costUsd" DECIMAL(12,6),
ALTER COLUMN "summary" DROP NOT NULL,
ALTER COLUMN "sections" DROP NOT NULL;
