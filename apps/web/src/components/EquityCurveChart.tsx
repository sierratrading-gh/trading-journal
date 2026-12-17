import { useEffect, useRef } from 'react';
import { BaselineSeries, ColorType, createChart, CrosshairMode, type IChartApi, type Time, type UTCTimestamp } from 'lightweight-charts';
import type { EquityPoint } from '@trading-journal/shared';
import { PNL_MASK, usePrivacy } from '../state/PrivacyContext';

interface Props {
  points: EquityPoint[];
  /** Recreate when theme/locale/tz change so colours and date labels stay correct. */
  theme: string;
  locale: string;
  timeZone: string;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * Cumulative net-P/L equity curve over the report range — a baseline series split at
 * zero (green above, red below). The x-axis is calendar dates (a report can span
 * months), unlike the intraday day curve. Points are pre-de-duped by second upstream.
 */
export function EquityCurveChart(props: Props): JSX.Element {
  const { points, theme, locale, timeZone } = props;
  const { hidePnl } = usePrivacy();
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || points.length === 0) return;

    const dateFmt = (ts: number): string =>
      new Intl.DateTimeFormat(locale, { timeZone, year: 'numeric', month: 'short', day: 'numeric' }).format(
        new Date(ts * 1000),
      );

    const pos = cssVar('--color-pnl-positive');
    const neg = cssVar('--color-pnl-negative');

    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: cssVar('--color-chart-bg') },
        textColor: cssVar('--color-chart-text'),
        fontFamily: cssVar('--font-sans'),
      },
      grid: {
        vertLines: { color: cssVar('--color-chart-grid') },
        horzLines: { color: cssVar('--color-chart-grid') },
      },
      rightPriceScale: { borderColor: cssVar('--color-chart-grid') },
      timeScale: {
        borderColor: cssVar('--color-chart-grid'),
        timeVisible: false,
        tickMarkFormatter: (ts: Time) => dateFmt(ts as number),
      },
      localization: { timeFormatter: (ts: Time) => dateFmt(ts as number) },
      crosshair: { mode: CrosshairMode.Magnet },
    });

    const series = chart.addSeries(BaselineSeries, {
      baseValue: { type: 'price', price: 0 },
      topLineColor: pos,
      topFillColor1: `${pos}33`,
      topFillColor2: `${pos}0a`,
      bottomLineColor: neg,
      bottomFillColor1: `${neg}0a`,
      bottomFillColor2: `${neg}33`,
      lineWidth: 2,
      priceFormat: hidePnl ? { type: 'custom', formatter: () => PNL_MASK } : undefined,
    });
    series.setData(points.map((p) => ({ time: p.time as UTCTimestamp, value: p.cumulativePnl })));
    chart.timeScale().fitContent();

    chartRef.current = chart;
    return () => {
      chart.remove();
      chartRef.current = null;
    };
  }, [points, theme, locale, timeZone, hidePnl]);

  return <div className="pnl-curve-container" ref={containerRef} />;
}
