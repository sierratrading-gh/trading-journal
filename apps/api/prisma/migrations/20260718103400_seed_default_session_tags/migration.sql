-- Seed a default session-label palette so the Close-session wizard's tag picker
-- is useful on every fresh install (mirrors the emotion-tag seed). Idempotent:
-- skips any label already present (unique on (type, name)), so it is safe on
-- existing databases and re-runs. Stable text ids keep these rows identifiable.
-- Must be a separate migration from the ALTER TYPE that added 'session': Postgres
-- cannot use a new enum value inside the transaction that created it.
INSERT INTO "tag" ("id", "type", "name", "color", "sortOrder", "createdAt") VALUES
  ('seed_session_disciplined', 'session', 'Disciplined',    '#22c55e', 0, CURRENT_TIMESTAMP),
  ('seed_session_patient',     'session', 'Patient',        '#14b8a6', 0, CURRENT_TIMESTAMP),
  ('seed_session_a_plus_only', 'session', 'A+ setups only', '#6366f1', 0, CURRENT_TIMESTAMP),
  ('seed_session_choppy',      'session', 'Choppy',         '#94a3b8', 0, CURRENT_TIMESTAMP),
  ('seed_session_trending',    'session', 'Trending',       '#3b82f6', 0, CURRENT_TIMESTAMP),
  ('seed_session_news_driven', 'session', 'News-driven',    '#f59e0b', 0, CURRENT_TIMESTAMP),
  ('seed_session_overtraded',  'session', 'Overtraded',     '#ef4444', 0, CURRENT_TIMESTAMP),
  ('seed_session_revenge_day', 'session', 'Revenge day',    '#dc2626', 0, CURRENT_TIMESTAMP),
  ('seed_session_rushed',      'session', 'Rushed',         '#f97316', 0, CURRENT_TIMESTAMP)
ON CONFLICT ("type", "name") DO NOTHING;
