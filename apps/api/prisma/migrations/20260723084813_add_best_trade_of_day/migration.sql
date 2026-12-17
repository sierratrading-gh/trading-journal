-- AlterTable
ALTER TABLE "session_review" ADD COLUMN     "bestTradeId" TEXT;

-- AddForeignKey
ALTER TABLE "session_review" ADD CONSTRAINT "session_review_bestTradeId_fkey" FOREIGN KEY ("bestTradeId") REFERENCES "trade"("id") ON DELETE SET NULL ON UPDATE CASCADE;
