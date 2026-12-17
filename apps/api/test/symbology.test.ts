import { describe, it, expect } from 'vitest';
import {
  decodeFuturesContract,
  extractRoot,
  normalizeSymbol,
  contractYearVariants,
  canonicalContract,
  isDecodableContract,
  isMicroRoot,
  suggestParentRoot,
  withRoot,
} from '../src/symbology/futures';

describe('decodeFuturesContract', () => {
  it('decodes a 2-digit-year symbol', () => {
    expect(decodeFuturesContract('ESM26')).toEqual({
      raw: 'ESM26',
      root: 'ES',
      monthCode: 'M',
      month: 6,
      year: 2026,
    });
  });

  it('decodes micro/other roots', () => {
    expect(decodeFuturesContract('MNQZ25')).toMatchObject({ root: 'MNQ', month: 12, year: 2025 });
    expect(decodeFuturesContract('CLZ25')).toMatchObject({ root: 'CL', month: 12, year: 2025 });
  });

  it('decodes numeric/mixed CME product codes (FX, micros, micro Russell)', () => {
    expect(decodeFuturesContract('6EU6', 2026)).toMatchObject({ root: '6E', month: 9, year: 2026 });
    expect(decodeFuturesContract('6JZ25')).toMatchObject({ root: '6J', month: 12, year: 2025 });
    expect(decodeFuturesContract('M6EU6', 2026)).toMatchObject({ root: 'M6E', month: 9, year: 2026 });
    expect(decodeFuturesContract('M2KZ25')).toMatchObject({ root: 'M2K', month: 12, year: 2025 });
  });

  it('rejects all-digit roots', () => {
    expect(decodeFuturesContract('1H5')).toBeNull();
  });

  it('disambiguates single-digit years using the reference year', () => {
    expect(decodeFuturesContract('ESM6', 2026)!.year).toBe(2026);
    expect(decodeFuturesContract('ESM4', 2026)!.year).toBe(2024); // nearest …4 to 2026
    expect(decodeFuturesContract('ESM9', 2026)!.year).toBe(2029);
  });

  it('returns null for non-futures symbols', () => {
    expect(decodeFuturesContract('AAPL')).toBeNull();
  });
});

describe('extractRoot', () => {
  it('extracts the instrument root', () => {
    expect(extractRoot('ESM26')).toBe('ES');
    expect(extractRoot('MESH26')).toBe('MES');
    expect(extractRoot('esm26.CME')).toBe('ES');
    expect(extractRoot('6EU6.CME')).toBe('6E');
    expect(extractRoot('M2KZ25')).toBe('M2K');
  });

  it('falls back to leading letters for unknown shapes', () => {
    expect(extractRoot('AAPL')).toBe('AAPL');
  });
});

describe('normalizeSymbol / contractYearVariants', () => {
  it('strips suffixes and uppercases', () => {
    expect(normalizeSymbol('  esm26.CME ')).toBe('ESM26');
  });

  it('produces single- then double-digit-year candidates', () => {
    const decoded = decodeFuturesContract('ESM26')!;
    expect(contractYearVariants(decoded)).toEqual(['ESM6', 'ESM26']);
  });
});

describe('canonicalContract', () => {
  it('collapses exchange-suffix variants of one contract to a single key (the download-once unit)', () => {
    // The real export: 4 raw symbols → 2 canonical contracts.
    expect(canonicalContract('MESM6.CME', 2026)).toBe('MESM26');
    expect(canonicalContract('MESM26_FUT_CME', 2026)).toBe('MESM26');
    expect(canonicalContract('MNQM6.CME', 2026)).toBe('MNQM26');
    expect(canonicalContract('MNQM26_FUT_CME', 2026)).toBe('MNQM26');
  });

  it('pads the year to two digits', () => {
    expect(canonicalContract('ESH5', 2005)).toBe('ESH05');
  });

  it('falls back to the normalized symbol when undecodable, and flags it', () => {
    expect(canonicalContract('WEIRD!!sym', 2026)).toBe('WEIRD');
    expect(isDecodableContract('WEIRD!!sym')).toBe(false);
    expect(isDecodableContract('MESM26_FUT_CME')).toBe(true);
  });
});

describe('isMicroRoot', () => {
  it('recognizes known CME micros', () => {
    expect(isMicroRoot('MNQ')).toBe(true);
    expect(isMicroRoot('MES')).toBe(true);
    expect(isMicroRoot('M2K')).toBe(true);
    expect(isMicroRoot('mnq')).toBe(true); // case-insensitive
  });
  it('rejects non-micros', () => {
    expect(isMicroRoot('NQ')).toBe(false);
    expect(isMicroRoot('ES')).toBe(false);
    expect(isMicroRoot('CL')).toBe(false);
  });
});

describe('suggestParentRoot', () => {
  it('maps known micros to their e-mini/parent data root', () => {
    expect(suggestParentRoot('MNQ')).toBe('NQ');
    expect(suggestParentRoot('MES')).toBe('ES');
    expect(suggestParentRoot('M2K')).toBe('RTY'); // not a strip-M case
    expect(suggestParentRoot('MGC')).toBe('GC');
  });
  it('falls back to stripping a leading M for other M-prefixed roots', () => {
    expect(suggestParentRoot('MXYZ')).toBe('XYZ');
  });
  it('returns null when there is no sensible guess', () => {
    expect(suggestParentRoot('NQ')).toBeNull();
    expect(suggestParentRoot('ES')).toBeNull();
  });
});

describe('withRoot', () => {
  it('re-renders a canonical under a different root, keeping month + year', () => {
    expect(withRoot('MNQU26', 'NQ')).toBe('NQU26');
    expect(withRoot('MESH25', 'ES')).toBe('ESH25');
    expect(withRoot('mnqu26', 'nq')).toBe('NQU26'); // normalizes
  });
  it('returns null for an undecodable canonical', () => {
    expect(withRoot('WEIRD', 'NQ')).toBeNull();
  });
});
