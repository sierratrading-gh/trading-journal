import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STT_REPLACEMENTS,
  DEFAULT_VOICE_CONFIG,
  applySttReplacements,
  formatSttReplacements,
  mergeVoiceConfig,
  parseSttReplacements,
} from '../src/index';

describe('applySttReplacements', () => {
  it('replaces trading tickers, indicators, and acronyms in English', () => {
    const input =
      'Took a long on m n q above v wap after an i f v g into p d h. My p and l was up 2 r multiple on s and p 500.';
    expect(applySttReplacements(input, DEFAULT_STT_REPLACEMENTS)).toBe(
      'Took a long on MNQ above VWAP after an IFVG into PDH. My P&L was up 2 R-multiple on S&P 500.',
    );
  });

  it('replaces dotted and phonetic variants without colliding on Spanish or English words', () => {
    const spanish = 'Este mes es importante, si el precio toca el v guap en ene cu miro mi pe y ele.';
    expect(applySttReplacements(spanish, DEFAULT_STT_REPLACEMENTS)).toBe(
      'Este mes es importante, si el precio toca el VWAP en NQ miro mi P&L.',
    );

    const english = 'To be or not to be, watching s.p.x. and micro gold before f o m c on sierra charts.';
    expect(applySttReplacements(english, DEFAULT_STT_REPLACEMENTS)).toBe(
      'To be or not to be, watching SPX and MGC before FOMC on Sierra Chart.',
    );
  });

  it('prefers longest match first and does not chain replacements', () => {
    const rules = {
      'a b': 'X',
      'a b c': 'Y',
      x: 'CHAINED',
    };
    expect(applySttReplacements('a b c and a b', rules)).toBe('Y and X');
  });

  it('inserts replacement values verbatim when they contain dollar signs', () => {
    expect(applySttReplacements('ten bucks', { 'ten bucks': '$10' })).toBe('$10');
    expect(applySttReplacements('foo', { foo: '$& $1' })).toBe('$& $1');
  });

  it('returns input unchanged when empty or rules are empty', () => {
    expect(applySttReplacements('', DEFAULT_STT_REPLACEMENTS)).toBe('');
    expect(applySttReplacements('hello vwap', {})).toBe('hello vwap');
  });
});

describe('parseSttReplacements & formatSttReplacements', () => {
  it('parses WinDictation-style TOML [replacements] and plain lines', () => {
    const raw = `
# Trading overrides
[replacements]
"s p x" = "SPX"
"S AND P" = "S&P"
  my setup = ORB
invalid line without equals
`;
    expect(parseSttReplacements(raw)).toEqual({
      's p x': 'SPX',
      's and p': 'S&P',
      'my setup': 'ORB',
    });
  });

  it('round-trips formatted replacements', () => {
    const sample = { 's p x': 'SPX', 'p and l': 'P&L', 'v wap': 'VWAP' };
    expect(parseSttReplacements(formatSttReplacements(sample))).toEqual(sample);
  });
});

describe('mergeVoiceConfig migration & validation', () => {
  it('automatically migrates legacy Piper voices and float16 compute type to Kokoro/Parakeet defaults', () => {
    const merged = mergeVoiceConfig(DEFAULT_VOICE_CONFIG, {
      sttEnabled: true,
      sttDevice: 'cuda',
      sttComputeType: 'float16',
      sttBeamSize: 5,
      ttsEnabled: true,
      ttsVoiceEn: 'en_US-joe-medium',
      ttsVoiceEs: 'es_AR-daniela-high',
    });
    expect(merged.sttDevice).toBe('cuda');
    expect(merged.sttComputeType).toBe('auto');
    expect(merged.ttsVoiceEn).toBe('af_heart');
    expect(merged.ttsVoiceEs).toBe('ef_dora');
    expect(merged.ttsSpeed).toBe(1.0);
    expect(merged.sttReplacements['s p x']).toBe('SPX');
    expect((merged as unknown as Record<string, unknown>).sttBeamSize).toBeUndefined();
  });

  it('accepts valid Kokoro voices, clamps speed, and sanitizes replacements', () => {
    const merged = mergeVoiceConfig(DEFAULT_VOICE_CONFIG, {
      ttsVoiceEn: 'am_michael',
      ttsVoiceEs: 'em_alex',
      ttsSpeed: 1.33,
      sttReplacements: { '  My Ticker ': '  MNQ  ', '': 'ignored', empty: '   ' },
    });
    expect(merged.ttsVoiceEn).toBe('am_michael');
    expect(merged.ttsVoiceEs).toBe('em_alex');
    expect(merged.ttsSpeed).toBe(1.35);
    expect(merged.sttReplacements).toEqual({ 'my ticker': 'MNQ' });
  });
});
