-- Clean up empty programmatic import batches (live/reconcile shells that have
-- 0 remaining executions due to duplicate-only live pushes or purged/deleted
-- accounts) and backfill accurate `rowCount` on active live batches.
-- Manual CSV batches (sourceKey IS NULL and source <> 'manual_reconcile') are
-- preserved so their archived CSV files remain downloadable.

DELETE FROM "import_batch" b
WHERE (b."sourceKey" IS NOT NULL OR b."source" = 'manual_reconcile')
  AND NOT EXISTS (
    SELECT 1 FROM "execution" e WHERE e."importBatchId" = b."id"
  );

UPDATE "import_batch" b
SET "rowCount" = sub.cnt
FROM (
  SELECT "importBatchId", COUNT(*)::int AS cnt
  FROM "execution"
  GROUP BY "importBatchId"
) sub
WHERE b."id" = sub."importBatchId"
  AND (b."sourceKey" IS NOT NULL OR b."source" = 'manual_reconcile');
