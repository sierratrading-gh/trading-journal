import { useEffect, useRef } from 'react';
import { AreaSeries, ColorType, createChart, CrosshairMode, type IChartApi, type Time, type UTCTimestamp } from 'lightweight-charts';
import type { EquityPoint } from '@trading-journal/shared';
import { PNL_MASK, usePrivacy } from '../state/PrivacyContext';

interface Props {
  points: EquityPoint[];
  theme: string;
  locale: string;
  timeZone: string;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * Underwater (drawdown) curve — the running peak-to-here give-back plotted as a red
 * area below zero. Reads off the equity curve's dips at a glance; the deepest point
 * is the range's max run-down. Shares the equity chart's date x-axis.
 */
export function DrawdownChart(props: Props): JSX.Element {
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

    const series = chart.addSeries(AreaSeries, {
      lineColor: neg,
      topColor: `${neg}55`,
      bottomColor: `${neg}05`,
      lineWidth: 2,
      priceFormat: hidePnl ? { type: 'custom', formatter: () => PNL_MASK } : undefined,
    });
    // Plot the give-back as a negative value so the area hangs below zero.
    series.setData(points.map((p) => ({ time: p.time as UTCTimestamp, value: -p.drawdown })));
    chart.timeScale().fitContent();

    chartRef.current = chart;
    return () => {
      chart.remove();
      chartRef.current = null;
    };
  }, [points, theme, locale, timeZone, hidePnl]);

  return <div className="report-dd-container" ref={containerRef} />;
}
