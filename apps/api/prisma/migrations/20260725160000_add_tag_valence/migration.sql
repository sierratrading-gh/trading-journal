-- Emotional valence for `emotion` tags: the picker (and the Cockpit review pills)
-- render positives first, then a divider, then negatives. Null = unclassified
-- (also the value for strategy/session tags, which have no valence).
CREATE TYPE "TagValence" AS ENUM ('positive', 'negative');

ALTER TABLE "tag" ADD COLUMN "valence" "TagValence";

-- Backfill the default emotion palette seeded by `seed_default_emotion_tags`.
-- Matched on name (not the seed ids) so hand-created duplicates of the same
-- emotion get classified too. Only touches rows still unclassified.
UPDATE "tag" SET "valence" = 'positive'
WHERE "type" = 'emotion' AND "valence" IS NULL
  AND "name" IN ('Calm', 'Confident', 'Disciplined', 'Excited', 'Happy', 'Hopeful', 'Relaxed');

UPDATE "tag" SET "valence" = 'negative'
WHERE "type" = 'emotion' AND "valence" IS NULL
  AND "name" IN ('Anxious', 'Bored', 'FOMO', 'Fearful', 'Frustrated', 'Greedy', 'Hesitant', 'Impatient', 'Revenge', 'Sad');
