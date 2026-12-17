-- Add the 'week' AI analysis scope (the weekly-review digest). Standalone, matching the
-- 'global' precedent: a new enum value is added on its own and only USED by later code
-- (never inside a migration), so there is no same-transaction use hazard.
-- AlterEnum
ALTER TYPE "AiScopeType" ADD VALUE 'week';
