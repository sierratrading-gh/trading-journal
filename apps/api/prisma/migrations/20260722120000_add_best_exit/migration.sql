-- Risk-constrained best-exit P/L (roadmap §4.1). Nullable: absence means no market data
-- or no cap to trail by — a normal outcome, never a violation.
-- AlterTable
ALTER TABLE "trade" ADD COLUMN     "bestExitPoints" DECIMAL(18,8),
ADD COLUMN     "bestExitUsd" DECIMAL(18,2);
