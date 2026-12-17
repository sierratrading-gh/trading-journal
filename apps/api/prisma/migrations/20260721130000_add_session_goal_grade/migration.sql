-- The graded-goal close-loop (roadmap §3.4): grade the day's focus (the pre-flight
-- intention) as the first close-session question. `goalMet` is a GoalOutcome
-- ("met" | "partial" | "missed", validated in the API); `goalNote` is the "why".
-- Both nullable — a session that was never reviewed, or a day with no focus set,
-- simply leaves them null. The pass/fail series feeds the weekly review.
-- AlterTable
ALTER TABLE "session_review" ADD COLUMN     "goalMet" TEXT,
ADD COLUMN     "goalNote" TEXT;
