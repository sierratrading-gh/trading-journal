-- Solution-focused exception journaling (roadmap §3.4): capture what the trader did RIGHT on
-- a day a historically-frequent tilt pattern didn't fire despite the setup. Accumulates into
-- a personal best-practices checklist shown in pre-flight.
-- CreateTable
CREATE TABLE "exception_note" (
    "id" TEXT NOT NULL,
    "tradingDate" TEXT NOT NULL,
    "patternType" "CockpitAlertType" NOT NULL,
    "prompt" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exception_note_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "exception_note_tradingDate_idx" ON "exception_note"("tradingDate");
