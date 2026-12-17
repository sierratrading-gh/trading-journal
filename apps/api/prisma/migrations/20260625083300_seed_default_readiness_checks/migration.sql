-- Seed a default "Mental readiness gate" checklist so the go/no-go self-check is
-- useful on every fresh install. These are a pre-market baseline (sleep, clarity,
-- emotional state, distractions, physical state) and are fully editable/removable
-- in Settings. Idempotent: stable text ids + ON CONFLICT DO NOTHING make this safe
-- to re-run and harmless on databases where the user has already curated the list.
INSERT INTO "readiness_check" ("id", "label", "sortOrder", "createdAt") VALUES
  ('seed_readiness_rested',       'Well rested (7+ hrs sleep)?',                       0, CURRENT_TIMESTAMP),
  ('seed_readiness_clear',        'Clear headed today?',                               1, CURRENT_TIMESTAMP),
  ('seed_readiness_neutral',      'Emotionally neutral (not tilted from yesterday)?',  2, CURRENT_TIMESTAMP),
  ('seed_readiness_distractions', 'No major life distractions?',                       3, CURRENT_TIMESTAMP),
  ('seed_readiness_physical',     'Physically well (fed, hydrated, not sick)?',        4, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
