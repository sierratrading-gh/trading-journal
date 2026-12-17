-- Per-instrument scratch band (ticks per contract) for the Cockpit revenge rule: a
-- close landing within ±scratchTicks didn't hurt, so the next entry isn't revenge.
-- NULL ⇒ the account-wide default (cockpit.tilt.revengeScratchTicks) applies.
-- AlterTable
ALTER TABLE "instrument" ADD COLUMN "scratchTicks" INTEGER;

-- Sensible starting bands for the markets this journal is used on. Only applied where
-- the user hasn't set one (every row is NULL right after the ADD COLUMN, so this is
-- effectively the seed; re-running is a no-op thanks to the IS NULL guard). Micros
-- share their mini's band — same price grid, same "did that hurt?" question.
UPDATE "instrument" SET "scratchTicks" = 2 WHERE "symbolRoot" IN ('ES', 'MES') AND "scratchTicks" IS NULL;
UPDATE "instrument" SET "scratchTicks" = 8 WHERE "symbolRoot" IN ('NQ', 'MNQ') AND "scratchTicks" IS NULL;
UPDATE "instrument" SET "scratchTicks" = 8 WHERE "symbolRoot" IN ('GC', 'MGC') AND "scratchTicks" IS NULL;
