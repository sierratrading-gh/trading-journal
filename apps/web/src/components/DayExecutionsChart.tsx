import { useEffect, useRef } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  LineSeries,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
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

interface Props {
  /** Candle context for the day; may be empty or not cover the fills. */
  bars: BarDto[];
  /** Every fill for the day (entries + exits) — always plotted. */
  markers: ChartMarkerDto[];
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
  /** Optional replay cutoff timestamp (epoch seconds) for whole-session replay. */
  replayCutoffTs?: number | null;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * The calendar day's executions on a chart. Unlike the single-trade chart, this
 * must show **every fill for the day even when market data doesn't cover them** —
 * a common case here since fills can be pre-market while fetched bars are RTH-only.
 * So fills are plotted as their own price series (markers always render), and the
 * candle backdrop is drawn only when it actually overlaps the fills' time range
 * (otherwise it would float in a disconnected, confusing gap).
 */
export function DayExecutionsChart(props: Props): JSX.Element {
  const {
    bars,
    markers,
    tickSize,
    intervalSec,
    theme,
    locale,
    timeZone,
    chartColors,
    replayCutoffTs = null,
  } = props;
  const { hideExecutionLabels } = usePrivacy();
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candlesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const markersApiRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || markers.length === 0) return;

    const timeFmt = (ts: number): string =>
      new Intl.DateTimeFormat(locale, {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(new Date(ts * 1000));

    // Explicit size (not autoSize): autoSize applies width on the first async
    // ResizeObserver tick, which races the initial setVisibleRange and would drop
    // it — leaving the chart on its default right-edge view instead of the fills.
    const chart = createChart(el, {
      width: el.clientWidth,
      height: el.clientHeight || 420,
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

    // Fills span and (optional) candle overlap.
    const fillTimes = markers.map((m) => m.time);
    const minFill = Math.min(...fillTimes);
    const maxFill = Math.max(...fillTimes);
    const overlaps =
      bars.length > 0 && bars[0]!.time <= maxFill && bars[bars.length - 1]!.time >= minFill;

    // Execution markers. `snap` decides where each lands on the time axis.
    const buildMarkers = (snap: (t: number) => number): SeriesMarker<Time>[] =>
      markers
        .map((m) => ({
          time: snap(m.time) as UTCTimestamp,
          position: m.side === 'buy' ? ('belowBar' as const) : ('aboveBar' as const),
          shape: m.side === 'buy' ? ('arrowUp' as const) : ('arrowDown' as const),
          color: cssVar(CHART_COLOR_CSS_VARS[markerColorRole(m.side, m.kind)]),
          text: hideExecutionLabels ? '' : `${m.qty}@${m.price}`,
        }))
        .sort((a, b) => (a.time as number) - (b.time as number));

    if (overlaps) {
      // Candles cover (part of) the fills: draw them and hang the markers off the
      // candle series, snapped to the bar bucket so each execution sits on its
      // candle. No separate fill series, so fills don't add phantom columns.
      const candles = chart.addSeries(CandlestickSeries, {
        upColor: cssVar('--color-chart-up'),
        downColor: cssVar('--color-chart-down'),
        wickUpColor: cssVar('--color-chart-up'),
        wickDownColor: cssVar('--color-chart-down'),
        borderVisible: false,
        priceFormat: { type: 'price', minMove: tickSize, precision: precisionFromTick(tickSize) },
      });
      candles.setData(
        bars.map((b) => ({ time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close })),
      );
      candlesRef.current = candles;
      markersApiRef.current = createSeriesMarkers(
        candles,
        buildMarkers((t) => Math.floor(t / intervalSec) * intervalSec),
      );
    } else {
      // No candle coverage (e.g. pre-market fills outside RTH market data): plot
      // the fills as their own price path so every execution still renders, with
      // markers at the raw fill times (the line is the only price reference here).
      const fillSeries = chart.addSeries(LineSeries, {
        color: cssVar('--color-text-subtle'),
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        lastValueVisible: false,
        priceLineVisible: false,
        crosshairMarkerVisible: false,
      });
      // A line series needs strictly-ascending unique times; collapse same-second fills.
      const byTime = new Map<number, number>();
      for (const m of markers) byTime.set(m.time, m.price);
      fillSeries.setData(
        [...byTime.entries()].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time: time as UTCTimestamp, value })),
      );
      createSeriesMarkers(fillSeries, buildMarkers((t) => t));
    }

    chartRef.current = chart;

    // Focus the initial view on the fills (with padding) so every execution is
    // clearly visible; candles in that window provide price context. Width is known
    // here, so the range applies immediately.
    const pad = Math.max(60, Math.round((maxFill - minFill) * 0.1));
    try {
      chart.timeScale().setVisibleRange({
        from: (minFill - pad) as UTCTimestamp,
        to: (maxFill + pad) as UTCTimestamp,
      });
    } catch {
      chart.timeScale().fitContent();
    }

    // Keep the chart width in sync with its container on resize.
    const ro = new ResizeObserver(() => chart.applyOptions({ width: el.clientWidth }));
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      candlesRef.current = null;
      markersApiRef.current = null;
    };
  }, [bars, markers, tickSize, intervalSec, theme, locale, timeZone, chartColors, hideExecutionLabels]);

  // In-place session replay slicing (updates candles & markers without recreating the chart).
  useEffect(() => {
    const candles = candlesRef.current;
    const markersApi = markersApiRef.current;
    if (!candles || !markersApi || bars.length === 0) return;

    const activeBars = replayCutoffTs != null ? bars.filter((b) => b.time <= replayCutoffTs) : bars;
    const activeMarkers =
      replayCutoffTs != null ? markers.filter((m) => m.time <= replayCutoffTs) : markers;

    candles.setData(
      activeBars.map((b) => ({
        time: b.time as UTCTimestamp,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      })),
    );
    markersApi.setMarkers(
      activeMarkers
        .map((m) => ({
          time: (Math.floor(m.time / intervalSec) * intervalSec) as UTCTimestamp,
          position: m.side === 'buy' ? ('belowBar' as const) : ('aboveBar' as const),
          shape: m.side === 'buy' ? ('arrowUp' as const) : ('arrowDown' as const),
          color: cssVar(CHART_COLOR_CSS_VARS[markerColorRole(m.side, m.kind)]),
          text: hideExecutionLabels ? '' : `${m.qty}@${m.price}`,
        }))
        .sort((a, b) => (a.time as number) - (b.time as number)),
    );
    if (replayCutoffTs != null) {
      chartRef.current?.timeScale().scrollToRealTime();
    }
  }, [replayCutoffTs, bars, markers, intervalSec, hideExecutionLabels]);

  return <div className="chart-container" ref={containerRef} />;
}
