-- Seed a default trading-psychology emotion palette so the emotion picker
-- (per-trade and per-day) is useful on every fresh install. Idempotent: skips
-- any emotion already present (unique on (type, name)), so it is safe on existing
-- databases and re-runs. Stable text ids keep these rows identifiable.
INSERT INTO "tag" ("id", "type", "name", "color", "sortOrder", "createdAt") VALUES
  ('seed_emotion_anxious',     'emotion', 'Anxious',     '#f97316', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_bored',       'emotion', 'Bored',       '#94a3b8', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_calm',        'emotion', 'Calm',        '#06b6d4', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_confident',   'emotion', 'Confident',   '#3b82f6', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_disciplined', 'emotion', 'Disciplined', '#6366f1', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_excited',     'emotion', 'Excited',     '#f59e0b', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_fomo',        'emotion', 'FOMO',        '#ec4899', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_fearful',     'emotion', 'Fearful',     '#a855f7', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_frustrated',  'emotion', 'Frustrated',  '#ef4444', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_greedy',      'emotion', 'Greedy',      '#d97706', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_happy',       'emotion', 'Happy',       '#22c55e', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_hesitant',    'emotion', 'Hesitant',    '#eab308', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_hopeful',     'emotion', 'Hopeful',     '#84cc16', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_impatient',   'emotion', 'Impatient',   '#fb7185', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_relaxed',     'emotion', 'Relaxed',     '#14b8a6', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_revenge',     'emotion', 'Revenge',     '#dc2626', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_sad',         'emotion', 'Sad',         '#64748b', 0, CURRENT_TIMESTAMP)
ON CONFLICT ("type", "name") DO NOTHING;
