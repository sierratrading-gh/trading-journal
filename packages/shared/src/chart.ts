/**
 * Chart colour configuration (Settings → Chart colours). Six user-configurable
 * roles — two candle colours and four execution-marker colours keyed on the
 * trade action (buy/sell × open/close) — stored independently per UI theme.
 *
 * This module is the single source of truth shared by: the API settings store,
 * the Settings colour pickers, the runtime CSS-variable injector, and the chart
 * components that read those variables. Defaults mirror the base values in
 * apps/web/src/theme/tokens.css (used for first paint / when unset).
 */

/** The six configurable colour roles on a chart. */
export interface ChartColorSet {
  /** Bullish (up) candle. */
  up: string;
  /** Bearish (down) candle. */
  down: string;
  /** Buy-to-open marker (long entry). */
  buyOpen: string;
  /** Buy-to-close marker (long exit — the close of the buy-side trade). */
  buyClose: string;
  /** Sell-to-open marker (short entry). */
  sellOpen: string;
  /** Sell-to-close marker (short exit — the close of the sell-side trade). */
  sellClose: string;
}

/** Per-theme chart colours (the UI theme is always 'light' or 'dark'). */
export interface ChartColors {
  light: ChartColorSet;
  dark: ChartColorSet;
}

/** Ordered colour roles — drives the Settings UI and validation. */
export const CHART_COLOR_ROLES = [
  'up',
  'down',
  'buyOpen',
  'buyClose',
  'sellOpen',
  'sellClose',
] as const;
export type ChartColorRole = (typeof CHART_COLOR_ROLES)[number];

/** CSS custom property each role maps to (read by the chart components). */
export const CHART_COLOR_CSS_VARS: Record<ChartColorRole, string> = {
  up: '--color-chart-up',
  down: '--color-chart-down',
  buyOpen: '--color-marker-buy-open',
  buyClose: '--color-marker-buy-close',
  sellOpen: '--color-marker-sell-open',
  sellClose: '--color-marker-sell-close',
};

/** Default colours per theme. Mirrors tokens.css; safe fallback when unset. */
export const DEFAULT_CHART_COLORS: ChartColors = {
  light: {
    up: '#15803d',
    down: '#b91c1c',
    buyOpen: '#2563eb',
    buyClose: '#0891b2',
    sellOpen: '#9333ea',
    sellClose: '#b45309',
  },
  dark: {
    up: '#3fb950',
    down: '#f85149',
    buyOpen: '#58a6ff',
    buyClose: '#56d4dd',
    sellOpen: '#bc8cff',
    sellClose: '#d29922',
  },
};

/** A 3- or 6-digit hex colour, e.g. "#22c55e". */
export function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v);
}

/**
 * Merge stored (possibly partial / untrusted) chart colours over the defaults,
 * keeping only known roles and valid hex values. Always returns a full object —
 * so callers (API `get`, the injector, the pickers) never see a missing colour.
 */
export function mergeChartColors(base: ChartColors, override: unknown): ChartColors {
  const pick = (theme: 'light' | 'dark'): ChartColorSet => {
    const o = (override as Partial<ChartColors> | null | undefined)?.[theme] as
      | Partial<ChartColorSet>
      | undefined;
    const out = { ...base[theme] };
    if (o) {
      for (const role of CHART_COLOR_ROLES) {
        if (isHexColor(o[role])) out[role] = o[role] as string;
      }
    }
    return out;
  };
  return { light: pick('light'), dark: pick('dark') };
}

/**
 * Map a chart marker (fill side + entry/exit) to its colour role. Roles are
 * paired by trade direction: a long trade uses buyOpen/buyClose and a short
 * uses sellOpen/sellClose — so an exit fill takes the colour of the side that
 * opened the trade (a sell fill that exits closes a long → buyClose).
 */
export function markerColorRole(side: 'buy' | 'sell', kind: 'entry' | 'exit'): ChartColorRole {
  if (kind === 'entry') return side === 'buy' ? 'buyOpen' : 'sellOpen';
  return side === 'sell' ? 'buyClose' : 'sellClose';
}
