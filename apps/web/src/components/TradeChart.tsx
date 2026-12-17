import { useEffect, useRef } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  type IChartApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  CHART_COLOR_CSS_VARS,
  markerColorRole,
  precisionFromTick,
  type BarDto,
  type ChartColors,
  type ChartMarkerDto,
} from '@trading-journal/shared';
import { usePrivacy } from '../state/PrivacyContext';

interface Range {
  from: number;
  to: number | null;
}

interface Props {
  bars: BarDto[];
  markers: ChartMarkerDto[];
  tradeWindow: Range;
  sessionWindow: { from: number; to: number } | null;
  view: 'trade' | 'session';
  /** Instrument tick size (e.g. ES = 0.25) — snaps the price scale/crosshair to ticks. */
  tickSize: number;
  /** Selected bar interval in seconds — drives whether the time axis shows seconds. */
  intervalSec: number;
  /** Recreate when theme/locale/tz change so colours and time labels stay correct. */
  theme: string;
  locale: string;
  timeZone: string;
  /** User chart colours — rebuild when they change (read live via CSS vars). */
  chartColors: ChartColors;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * Static annotated chart: Lightweight Charts renders the OHLCV bars with
 * executions overlaid as series markers. All colours come from theme tokens;
 * axis times render in the display timezone.
 */
export function TradeChart(props: Props): JSX.Element {
  const { bars, markers, tradeWindow, sessionWindow, view, tickSize, intervalSec, theme, locale, timeZone, chartColors } =
    props;
  const { hideExecutionLabels } = usePrivacy();
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || bars.length === 0) return;

    const timeFmt = (ts: number): string =>
      new Intl.DateTimeFormat(locale, {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(new Date(ts * 1000));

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
        secondsVisible: intervalSec < 60,
        tickMarkFormatter: (ts: Time) => timeFmt(ts as number),
      },
      localization: { timeFormatter: (ts: Time) => timeFmt(ts as number) },
      crosshair: { mode: CrosshairMode.Magnet },
    });

    const series = chart.addSeries(CandlestickSeries, {
      upColor: cssVar('--color-chart-up'),
      downColor: cssVar('--color-chart-down'),
      wickUpColor: cssVar('--color-chart-up'),
      wickDownColor: cssVar('--color-chart-down'),
      borderVisible: false,
      priceFormat: { type: 'price', minMove: tickSize, precision: precisionFromTick(tickSize) },
    });
    series.setData(
      bars.map((b) => ({ time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close })),
    );

    // Snap each execution onto the bar it falls in — bars are bucketed to
    // intervalSec (floor(time/interval)*interval), so a raw fill time landing
    // between buckets makes Lightweight Charts insert a phantom column for the
    // marker instead of drawing it on the candle where the fill happened.
    const toBucket = (t: number): UTCTimestamp => (Math.floor(t / intervalSec) * intervalSec) as UTCTimestamp;
    const seriesMarkers: SeriesMarker<Time>[] = markers
      .map((m) => ({
        time: toBucket(m.time),
        position: m.side === 'buy' ? ('belowBar' as const) : ('aboveBar' as const),
        shape: m.side === 'buy' ? ('arrowUp' as const) : ('arrowDown' as const),
        color: cssVar(CHART_COLOR_CSS_VARS[markerColorRole(m.side, m.kind)]),
        text: hideExecutionLabels ? '' : `${m.qty}@${m.price}`,
      }))
      .sort((a, b) => (a.time as number) - (b.time as number));
    createSeriesMarkers(series, seriesMarkers);

    chartRef.current = chart;
    return () => {
      chart.remove();
      chartRef.current = null;
    };
  }, [bars, markers, theme, locale, timeZone, tickSize, intervalSec, chartColors, hideExecutionLabels]);

  // Apply the selected zoom window (kept separate so toggling doesn't rebuild the chart).
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || bars.length === 0) return;
    const first = bars[0]!.time;
    const last = bars[bars.length - 1]!.time;
    // Context padding around the trade window: at least ~20 bars on each side (so
    // coarser intervals aren't cramped against the chart edge) or 30% of the
    // trade's own duration, whichever is larger. Clamped to the fetched data below.
    const isOpen = tradeWindow.to == null;
    const dur = (tradeWindow.to ?? last) - tradeWindow.from;
    // An open trade has no exit yet, so its held duration (last − entry) can be tiny
    // for a just-entered position — the default padding then collapses the view onto
    // the entry candle. Give open trades a generous fixed context (~120 bars before
    // entry) so the run-up into the live position stays visible.
    const pad = isOpen
      ? Math.max(intervalSec * 120, Math.round(dur * 0.3))
      : Math.max(intervalSec * 20, Math.round(dur * 0.3));

    const from =
      view === 'session' && sessionWindow ? sessionWindow.from : Math.max(first, tradeWindow.from - pad);
    const to =
      view === 'session' && sessionWindow
        ? sessionWindow.to
        : Math.min(last, (tradeWindow.to ?? last) + pad);

    // Defer to the next frame so autoSize has measured the container first —
    // otherwise setVisibleRange can run against a 0-width chart and be dropped,
    // leaving the default right-edge view instead of the requested window.
    const raf = requestAnimationFrame(() => {
      try {
        chart.timeScale().setVisibleRange({ from: from as UTCTimestamp, to: to as UTCTimestamp });
      } catch {
        chart.timeScale().fitContent();
      }
    });
    return () => cancelAnimationFrame(raf);
    // Includes everything that rebuilds the chart above (theme/locale/timeZone/
    // tickSize/markers), not just the window inputs — a rebuilt chart starts at
    // its default right-edge view, so the trade window must be re-applied after
    // any rebuild (e.g. toggling the theme), not only when the view changes.
  }, [
    view,
    bars,
    markers,
    tradeWindow,
    sessionWindow,
    intervalSec,
    theme,
    locale,
    timeZone,
    tickSize,
    chartColors,
    hideExecutionLabels,
  ]);

  return <div className="chart-container" ref={containerRef} />;
}
