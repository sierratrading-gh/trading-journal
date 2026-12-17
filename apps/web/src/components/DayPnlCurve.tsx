import { useEffect, useRef } from 'react';
import { BaselineSeries, ColorType, createChart, CrosshairMode, type IChartApi, type Time, type UTCTimestamp } from 'lightweight-charts';
import type { CalendarPnlPointDto } from '@trading-journal/shared';
import { PNL_MASK, usePrivacy } from '../state/PrivacyContext';

interface Props {
  points: CalendarPnlPointDto[];
  /** Recreate when theme/locale/tz change so colours and time labels stay correct. */
  theme: string;
  locale: string;
  timeZone: string;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * The day's cumulative realized-P/L curve — a baseline series split at zero (green
 * above, red below) so max run-up and max run-down read off the shape directly.
 */
export function DayPnlCurve(props: Props): JSX.Element {
  const { points, theme, locale, timeZone } = props;
  const { hidePnl } = usePrivacy();
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || points.length === 0) return;

    const timeFmt = (ts: number): string =>
      new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(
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
        timeVisible: true,
        tickMarkFormatter: (ts: Time) => timeFmt(ts as number),
      },
      localization: { timeFormatter: (ts: Time) => timeFmt(ts as number) },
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
    // Guard against points sharing a timestamp (last value wins): lightweight-charts
    // requires strictly ascending times, silently drawing nothing on duplicates.
    const data: { time: UTCTimestamp; value: number }[] = [];
    for (const p of [...points].sort((a, b) => a.time - b.time)) {
      const item = { time: p.time as UTCTimestamp, value: p.cumulativePnl };
      if (data[data.length - 1]?.time === item.time) data[data.length - 1] = item;
      else data.push(item);
    }
    series.setData(data);
    chart.timeScale().fitContent();

    chartRef.current = chart;
    return () => {
      chart.remove();
      chartRef.current = null;
    };
  }, [points, theme, locale, timeZone, hidePnl]);

  return <div className="pnl-curve-container" ref={containerRef} />;
}
