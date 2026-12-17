-- Persist the confirmed import template (column mapping + parse options:
-- source timezone, delimiter, price scale, side vocab) on each batch.
ALTER TABLE "import_batch" ADD COLUMN "template" JSONB;
