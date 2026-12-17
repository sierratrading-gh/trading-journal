-- The weekly review ritual (roadmap §3.4) — the week's closing mirror of SessionReview.
-- One row per week, keyed by the week-start (Sunday) date in the display timezone. All
-- the figures shown on the weekly page are computed on read; only these editable fields
-- are stored: focus (the one thing to carry into next week — seeds the daily intention),
-- focusGrade (a GoalOutcome grading the PRIOR week's focus), notes, and the closed stamp.
-- CreateTable
CREATE TABLE "weekly_review" (
    "weekStart" TEXT NOT NULL,
    "focus" TEXT,
    "focusGrade" TEXT,
    "notes" TEXT,
    "closedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "weekly_review_pkey" PRIMARY KEY ("weekStart")
);
