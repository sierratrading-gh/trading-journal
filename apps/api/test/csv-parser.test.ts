import { describe, it, expect } from 'vitest';
import { tokenizeCsv, parseCsv } from '../src/import/csv-parser';

describe('tokenizeCsv', () => {
  it('parses simple rows', () => {
    expect(tokenizeCsv('a,b,c\n1,2,3')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
  });

  it('handles quoted fields containing the delimiter', () => {
    expect(tokenizeCsv('a,"b,c",d')).toEqual([['a', 'b,c', 'd']]);
  });

  it('handles escaped quotes', () => {
    expect(tokenizeCsv('"she said ""hi""",x')).toEqual([['she said "hi"', 'x']]);
  });

  it('handles CRLF line endings', () => {
    expect(tokenizeCsv('a,b\r\n1,2\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('handles newlines embedded in quoted fields', () => {
    expect(tokenizeCsv('a,"line1\nline2",c')).toEqual([['a', 'line1\nline2', 'c']]);
  });

  it('tokenizes tab-separated values (Sierra Trade Activity Log)', () => {
    expect(tokenizeCsv('a\tb\tc\n1\t2\t3', '\t')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
    // Commas inside tab-separated fields are ordinary characters.
    expect(tokenizeCsv('Note\tx\nSimpleBracket,twconfig\ty', '\t')).toEqual([
      ['Note', 'x'],
      ['SimpleBracket,twconfig', 'y'],
    ]);
  });
});

describe('parseCsv', () => {
  it('splits header from rows and trims the header', () => {
    const out = parseCsv(' name , value \nfoo,1\nbar,2\n');
    expect(out.header).toEqual(['name', 'value']);
    expect(out.rows).toEqual([
      ['foo', '1'],
      ['bar', '2'],
    ]);
  });

  it('drops fully-blank trailing lines', () => {
    const out = parseCsv('a,b\n1,2\n\n');
    expect(out.rows).toEqual([['1', '2']]);
  });
});
