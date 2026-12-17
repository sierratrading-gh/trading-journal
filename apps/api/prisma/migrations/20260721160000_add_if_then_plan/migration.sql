-- Implementation intentions (roadmap §3.4): standing {if trigger → then response} pairs the
-- Cockpit fires at the trigger moment. Plus the pre-flight premortem (DayPlan.premortem) and
-- its close-session grade (SessionReview.premortemHit, a GoalOutcome).
-- CreateTable
CREATE TABLE "if_then_plan" (
    "id" TEXT NOT NULL,
    "trigger" "CockpitAlertType" NOT NULL,
    "response" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "if_then_plan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "if_then_plan_trigger_idx" ON "if_then_plan"("trigger");

-- AlterTable
ALTER TABLE "day_plan" ADD COLUMN "premortem" TEXT;

-- AlterTable
ALTER TABLE "session_review" ADD COLUMN "premortemHit" TEXT;
