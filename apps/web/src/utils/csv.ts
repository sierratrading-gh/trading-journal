/**
 * Client-side CSV download from already-fetched report rows — no backend route, in
 * keeping with the app's no-server-files ethos. Values are RFC-4180 quoted only when
 * they contain a comma, quote, or newline.
 */
function escapeCell(value: string | number): string {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Trigger a download of `rows` (with a `headers` row) as `<filename>.csv`. */
export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>): void {
  const lines = [headers, ...rows].map((cells) => cells.map(escapeCell).join(','));
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
