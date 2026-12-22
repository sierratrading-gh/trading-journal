-- Scaled take-profit legs, closing/trailed stop tracking, and post-exit MFE/MAE continuation metrics.
ALTER TABLE "trade" ADD COLUMN "postExitMfePoints" DECIMAL(18,8);
ALTER TABLE "trade" ADD COLUMN "postExitMaePoints" DECIMAL(18,8);
ALTER TABLE "trade" ADD COLUMN "postExitMfeUsd" DECIMAL(18,2);
ALTER TABLE "trade" ADD COLUMN "postExitMaeUsd" DECIMAL(18,2);
ALTER TABLE "trade" ADD COLUMN "postExitMfeAtUtc" TIMESTAMPTZ(3);
ALTER TABLE "trade" ADD COLUMN "postExitCutoffUtc" TIMESTAMPTZ(3);
ALTER TABLE "trade" ADD COLUMN "postExitStopPrice" DECIMAL(18,8);
ALTER TABLE "trade" ADD COLUMN "postExitStoppedOut" BOOLEAN;
ALTER TABLE "trade" ADD COLUMN "postExitStoppedAtUtc" TIMESTAMPTZ(3);
ALTER TABLE "trade" ADD COLUMN "closingStopPrice" DECIMAL(18,8);
ALTER TABLE "trade" ADD COLUMN "manualTargetLegs" JSONB;
