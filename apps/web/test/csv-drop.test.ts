import { describe, expect, it } from 'vitest';
import { isCsvLikeDrag, isSupportedCsvFile } from '../src/components/GlobalCsvDropOverlay';

function makeDataTransfer(
  types: string[],
  items: Array<{ kind: string; type: string }> = [],
): DataTransfer {
  return { types, items } as unknown as DataTransfer;
}

function makeFile(name: string, type = ''): File {
  return { name, type } as unknown as File;
}

describe('GlobalCsvDropOverlay file filtering', () => {
  it('accepts file drags with CSV, text, or empty MIME types', () => {
    expect(isCsvLikeDrag(makeDataTransfer(['Files'], [{ kind: 'file', type: 'text/csv' }]))).toBe(true);
    expect(isCsvLikeDrag(makeDataTransfer(['Files'], [{ kind: 'file', type: 'text/plain' }]))).toBe(true);
    expect(isCsvLikeDrag(makeDataTransfer(['Files'], [{ kind: 'file', type: '' }]))).toBe(true);
    expect(isCsvLikeDrag(makeDataTransfer(['Files']))).toBe(true);
  });

  it('ignores non-file drags and pure image drags so screenshot dropzones are untouched', () => {
    expect(isCsvLikeDrag(null)).toBe(false);
    expect(isCsvLikeDrag(makeDataTransfer(['text/plain']))).toBe(false);
    expect(isCsvLikeDrag(makeDataTransfer(['Files'], [{ kind: 'file', type: 'image/png' }]))).toBe(false);
    expect(
      isCsvLikeDrag(
        makeDataTransfer(
          ['Files'],
          [
            { kind: 'file', type: 'image/png' },
            { kind: 'file', type: 'image/jpeg' },
          ],
        ),
      ),
    ).toBe(false);
  });

  it('recognizes supported export extensions and MIME types', () => {
    expect(isSupportedCsvFile(makeFile('fills.csv'))).toBe(true);
    expect(isSupportedCsvFile(makeFile('fills.csv', 'application/vnd.ms-excel'))).toBe(true);
    expect(isSupportedCsvFile(makeFile('SierraExport.TXT'))).toBe(true);
    expect(isSupportedCsvFile(makeFile('trades.tsv'))).toBe(true);
    expect(isSupportedCsvFile(makeFile('export', 'text/csv'))).toBe(true);
    expect(isSupportedCsvFile(makeFile('workbook.xls', 'application/vnd.ms-excel'))).toBe(false);
    expect(isSupportedCsvFile(makeFile('workbook.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'))).toBe(true);
    expect(isSupportedCsvFile(makeFile('flex.xml', 'application/xml'))).toBe(true);
    expect(isSupportedCsvFile(makeFile('statement.html', 'text/html'))).toBe(true);
    expect(isSupportedCsvFile(makeFile('report.pdf', 'application/pdf'))).toBe(false);
    expect(isSupportedCsvFile(makeFile('chart.png', 'image/png'))).toBe(false);
    expect(isSupportedCsvFile(makeFile('archive.zip', 'application/zip'))).toBe(false);
  });
});
