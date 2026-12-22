/**
 * Minimal, zero-dependency HTML table extractor used for MetaTrader 4 & 5
 * HTML statement exports. Strips tags and decodes common HTML entities cleanly.
 */

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)));
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extract all rows (`<tr>`) and their cells (`<td>`/`<th>`) from an HTML document. */
export function extractHtmlTableRows(html: string): string[][] {
  const rows: string[][] = [];
  const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  const cellRegex = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi;

  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRegex.exec(html)) !== null) {
    const inner = trMatch[1] ?? '';
    const cells: string[] = [];
    let cellMatch: RegExpExecArray | null;
    cellRegex.lastIndex = 0;
    while ((cellMatch = cellRegex.exec(inner)) !== null) {
      cells.push(stripTags(cellMatch[1] ?? ''));
    }
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}
