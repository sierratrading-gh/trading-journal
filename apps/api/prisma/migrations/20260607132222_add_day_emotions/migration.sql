-- CreateEnum
CREATE TYPE "DayPeriod" AS ENUM ('premarket', 'midday', 'endofday');

-- CreateTable
CREATE TABLE "day_emotion" (
    "tradingDate" TEXT NOT NULL,
    "period" "DayPeriod" NOT NULL,
    "tagId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "day_emotion_pkey" PRIMARY KEY ("tradingDate","period","tagId")
);

-- CreateIndex
CREATE INDEX "day_emotion_tagId_idx" ON "day_emotion"("tagId");

-- AddForeignKey
ALTER TABLE "day_emotion" ADD CONSTRAINT "day_emotion_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "tag"("id") ON DELETE CASCADE ON UPDATE CASCADE;
