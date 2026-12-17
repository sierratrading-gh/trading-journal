-- AlterTable
ALTER TABLE "session_review" ADD COLUMN     "worstTradeId" TEXT,
ADD COLUMN     "worstTradeNote" TEXT;

-- AddForeignKey
ALTER TABLE "session_review" ADD CONSTRAINT "session_review_worstTradeId_fkey" FOREIGN KEY ("worstTradeId") REFERENCES "trade"("id") ON DELETE SET NULL ON UPDATE CASCADE;
