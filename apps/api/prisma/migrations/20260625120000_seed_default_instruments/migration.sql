-- Seed the default CME contract specs so a fresh install can import trades without
-- setup. Until now instruments were only created by the `prisma db seed` script,
-- which the Docker entrypoint runs non-fatally (`|| echo skipped`) — so any install
-- where that step is skipped or fails came up with an empty Contract specifications
-- list (while emotion tags / readiness checks survived, since those are seeded by
-- their own migrations). Moving the baseline here makes `migrate deploy` the single
-- source of truth for reference data.
--
-- Idempotent: stable text ids + ON CONFLICT ("symbolRoot") DO NOTHING make this safe
-- to re-run and harmless on databases that already have these symbols (it never
-- overwrites a spec the user edited in Settings → Symbols).
--
-- tickSize values that look unusual are exact: treasuries trade in binary fractions
-- of 1/32, and grains are quoted in cents/bushel (so 1.0 = 1¢ → $50/contract).
INSERT INTO "instrument" ("id", "symbolRoot", "databentoDataset", "pointValue", "tickSize", "currency", "description") VALUES
  -- Equity index (minis + micros)
  ('seed_instrument_es',  'ES',  'GLBX.MDP3', 50,       0.25,       'USD', 'E-mini S&P 500'),
  ('seed_instrument_mes', 'MES', 'GLBX.MDP3', 5,        0.25,       'USD', 'Micro E-mini S&P 500'),
  ('seed_instrument_nq',  'NQ',  'GLBX.MDP3', 20,       0.25,       'USD', 'E-mini Nasdaq-100'),
  ('seed_instrument_mnq', 'MNQ', 'GLBX.MDP3', 2,        0.25,       'USD', 'Micro E-mini Nasdaq-100'),
  ('seed_instrument_ym',  'YM',  'GLBX.MDP3', 5,        1.0,        'USD', 'E-mini Dow ($5)'),
  ('seed_instrument_mym', 'MYM', 'GLBX.MDP3', 0.5,      1.0,        'USD', 'Micro E-mini Dow'),
  ('seed_instrument_rty', 'RTY', 'GLBX.MDP3', 50,       0.1,        'USD', 'E-mini Russell 2000'),
  ('seed_instrument_m2k', 'M2K', 'GLBX.MDP3', 5,        0.1,        'USD', 'Micro E-mini Russell 2000'),
  -- Energy & metals
  ('seed_instrument_cl',  'CL',  'GLBX.MDP3', 1000,     0.01,       'USD', 'Crude Oil (WTI)'),
  ('seed_instrument_mcl', 'MCL', 'GLBX.MDP3', 100,      0.01,       'USD', 'Micro Crude Oil'),
  ('seed_instrument_gc',  'GC',  'GLBX.MDP3', 100,      0.1,        'USD', 'Gold'),
  ('seed_instrument_mgc', 'MGC', 'GLBX.MDP3', 10,       0.1,        'USD', 'Micro Gold'),
  ('seed_instrument_ng',  'NG',  'GLBX.MDP3', 10000,    0.001,      'USD', 'Henry Hub Natural Gas'),
  ('seed_instrument_si',  'SI',  'GLBX.MDP3', 5000,     0.005,      'USD', 'Silver'),
  ('seed_instrument_sil', 'SIL', 'GLBX.MDP3', 1000,     0.005,      'USD', 'Micro Silver'),
  ('seed_instrument_hg',  'HG',  'GLBX.MDP3', 25000,    0.0005,     'USD', 'Copper'),
  -- US Treasuries (CBOT) — 1 point = $1,000 ($2,000 for ZT); ticks are fractions of 1/32.
  ('seed_instrument_zb',  'ZB',  'GLBX.MDP3', 1000,     0.03125,    'USD', '30-Year U.S. Treasury Bond'),
  ('seed_instrument_zn',  'ZN',  'GLBX.MDP3', 1000,     0.015625,   'USD', '10-Year U.S. Treasury Note'),
  ('seed_instrument_zf',  'ZF',  'GLBX.MDP3', 1000,     0.0078125,  'USD', '5-Year U.S. Treasury Note'),
  ('seed_instrument_zt',  'ZT',  'GLBX.MDP3', 2000,     0.00390625, 'USD', '2-Year U.S. Treasury Note'),
  -- Grains (CBOT) — quoted in cents/bushel; 5,000 bu → 1¢ = $50, min tick ¼¢ = $12.50.
  ('seed_instrument_zc',  'ZC',  'GLBX.MDP3', 50,       0.25,       'USD', 'Corn'),
  ('seed_instrument_zs',  'ZS',  'GLBX.MDP3', 50,       0.25,       'USD', 'Soybeans'),
  ('seed_instrument_zw',  'ZW',  'GLBX.MDP3', 50,       0.25,       'USD', 'Chicago SRW Wheat'),
  -- FX (CME) — quoted USD per unit; pointValue is the contract size in foreign currency.
  ('seed_instrument_6e',  '6E',  'GLBX.MDP3', 125000,   0.00005,    'USD', 'Euro FX'),
  ('seed_instrument_6b',  '6B',  'GLBX.MDP3', 62500,    0.0001,     'USD', 'British Pound'),
  ('seed_instrument_6j',  '6J',  'GLBX.MDP3', 12500000, 0.0000005,  'USD', 'Japanese Yen'),
  ('seed_instrument_6a',  '6A',  'GLBX.MDP3', 100000,   0.0001,     'USD', 'Australian Dollar'),
  ('seed_instrument_6c',  '6C',  'GLBX.MDP3', 100000,   0.00005,    'USD', 'Canadian Dollar'),
  ('seed_instrument_6s',  '6S',  'GLBX.MDP3', 125000,   0.0001,     'USD', 'Swiss Franc'),
  ('seed_instrument_m6e', 'M6E', 'GLBX.MDP3', 12500,    0.0001,     'USD', 'Micro EUR/USD')
ON CONFLICT ("symbolRoot") DO NOTHING;
