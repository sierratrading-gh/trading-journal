-- Expand the default tag palettes across all 3 categories (strategy, emotion, session)
-- so every fresh install starts with a rich, ready-to-use taxonomy.
-- Idempotent (`ON CONFLICT ("type", "name") DO NOTHING`) so existing installs keep
-- their custom edits and never get duplicate rows.

-- Align the earlier default "Impatient" emotion tag with the split action/profits pair
-- on fresh installs (no-op if already renamed or customized).
UPDATE "tag"
SET "name" = 'Impatient for action'
WHERE "id" = 'seed_emotion_impatient'
  AND "type" = 'emotion'
  AND "name" = 'Impatient'
  AND NOT EXISTS (
    SELECT 1 FROM "tag" WHERE "type" = 'emotion' AND "name" = 'Impatient for action'
  );

-- Clean up minor spelling typos if present so existing DBs don't get duplicates.
UPDATE "tag"
SET "name" = 'Order Flow Reversal'
WHERE "type" = 'strategy'
  AND "name" = 'Order Flow Reservsal'
  AND NOT EXISTS (
    SELECT 1 FROM "tag" WHERE "type" = 'strategy' AND "name" = 'Order Flow Reversal'
  );

UPDATE "tag"
SET "name" = 'Detached'
WHERE "type" = 'emotion'
  AND "name" = 'Detatched'
  AND NOT EXISTS (
    SELECT 1 FROM "tag" WHERE "type" = 'emotion' AND "name" = 'Detached'
  );

-- Default strategy tags
INSERT INTO "tag" ("id", "type", "name", "color", "valence", "sortOrder", "createdAt") VALUES
  ('seed_strategy_directional_continuation',     'strategy', 'Directional Continuation',     '#63f2b0', NULL, 0, CURRENT_TIMESTAMP),
  ('seed_strategy_extreme_mean_reversion',       'strategy', 'Extreme Mean Reversion',       '#f2b064', NULL, 0, CURRENT_TIMESTAMP),
  ('seed_strategy_order_flow_reversal',          'strategy', 'Order Flow Reversal',          '#3381ff', NULL, 0, CURRENT_TIMESTAMP),
  ('seed_strategy_poor_structure_reversal',      'strategy', 'Poor structure reversal',      '#f27964', NULL, 0, CURRENT_TIMESTAMP),
  ('seed_strategy_rejection_key_level',          'strategy', 'Rejection Key Level',          '#9563f2', NULL, 0, CURRENT_TIMESTAMP),
  ('seed_strategy_rejection_previous_reference', 'strategy', 'Rejection Previous Reference', '#be27b2', NULL, 0, CURRENT_TIMESTAMP),
  ('seed_strategy_scalp_momentum',               'strategy', 'Scalp + Momentum',             '#239f90', NULL, 0, CURRENT_TIMESTAMP),
  ('seed_strategy_scalp_target',                 'strategy', 'Scalp + Target',               '#e164f2', NULL, 0, CURRENT_TIMESTAMP),
  ('seed_strategy_trapped_traders',              'strategy', 'Trapped Traders',              '#64c7f2', NULL, 0, CURRENT_TIMESTAMP)
ON CONFLICT ("type", "name") DO NOTHING;

-- Expanded default emotion tags (positive + negative)
INSERT INTO "tag" ("id", "type", "name", "color", "valence", "sortOrder", "createdAt") VALUES
  -- Positive
  ('seed_emotion_accepting',            'emotion', 'Accepting',             '#44d6af', 'positive', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_detached',             'emotion', 'Detached',              '#cc6f32', 'positive', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_focused',              'emotion', 'Focused',               '#9e3353', 'positive', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_grounded',             'emotion', 'Grounded',              '#8ee54c', 'positive', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_objective',            'emotion', 'Objective',             '#d7c630', 'positive', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_patient',              'emotion', 'Patient',               '#3bdb39', 'positive', 0, CURRENT_TIMESTAMP),
  -- Negative
  ('seed_emotion_disappointment',       'emotion', 'Disappointment',        '#64f2a8', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_discouraged',          'emotion', 'Discouraged',           '#f264a8', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_exhausted',            'emotion', 'Exhausted',             '#259340', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_fatigued',             'emotion', 'Fatigued',              '#7b3ba5', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_guilt',                'emotion', 'Guilt',                 '#f2be64', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_impatient_action',     'emotion', 'Impatient for action',  '#fb7185', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_impatient_profits',    'emotion', 'Impatient for profits', '#272882', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_impulsiveness',        'emotion', 'Impulsiveness',         '#7979a0', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_indecision',           'emotion', 'Indecision',            '#4d6f61', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_nervous',              'emotion', 'Nervous',               '#97be9f', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_rage',                 'emotion', 'Rage',                  '#c3681d', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_recklessness',         'emotion', 'Recklessness',          '#a4844c', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_regret',               'emotion', 'Regret',                '#c21919', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_shame',                'emotion', 'Shame',                 '#a519b8', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_sleepiness',           'emotion', 'Sleepiness',            '#0a0ef0', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_stress',               'emotion', 'Stress',                '#92189a', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_unfocused',            'emotion', 'Unfocused',             '#64c7f2', 'negative', 0, CURRENT_TIMESTAMP),
  ('seed_emotion_worry',                'emotion', 'Worry',                 '#ff007b', 'negative', 0, CURRENT_TIMESTAMP)
ON CONFLICT ("type", "name") DO NOTHING;

-- Expanded default session tags
INSERT INTO "tag" ("id", "type", "name", "color", "valence", "sortOrder", "createdAt") VALUES
  ('seed_session_defeat',  'session', 'Defeat',  '#6366f1', NULL, 0, CURRENT_TIMESTAMP),
  ('seed_session_flow',    'session', 'Flow',    '#6366f1', NULL, 0, CURRENT_TIMESTAMP),
  ('seed_session_focused', 'session', 'Focused', '#6366f1', NULL, 0, CURRENT_TIMESTAMP)
ON CONFLICT ("type", "name") DO NOTHING;
