import { useEffect, useMemo, useRef } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  aggregateBars,
  CHART_COLOR_CSS_VARS,
  fitChartIntervalSeconds,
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
  /** Optional replay cutoff timestamp (epoch seconds). When set, hides future bars and fills in-place without rebuilding the chart. */
  replayCutoffTs?: number | null;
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
  const {
    bars,
    markers,
    tradeWindow,
    sessionWindow,
    view,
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
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const markersApiRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);

  const visibleWindow = useMemo(() => {
    if (bars.length === 0) return null;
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
    return { from, to };
  }, [bars, view, tradeWindow, sessionWindow, intervalSec]);

  // Lightweight Charts clamps zoom-out at minBarSpacing (0.5 px), so a ~1,200 px
  // chart can show at most ~2,200 bars. Auto-coarsen for the current view when
  // the requested range exceeds that budget (e.g. "Full session" or a multi-hour
  // trade at 1s) without mutating the user's saved interval preference.
  const { displayBars, displayIntervalSec } = useMemo(() => {
    if (!visibleWindow || bars.length === 0) {
      return { displayBars: bars, displayIntervalSec: intervalSec };
    }
    const width = containerRef.current?.clientWidth || 1000;
    const maxVisibleBars = Math.max(200, Math.floor((width - 80) / 0.5));
    const fitted = fitChartIntervalSeconds(bars, intervalSec, visibleWindow.from, visibleWindow.to, maxVisibleBars);
    if (fitted <= intervalSec) {
      return { displayBars: bars, displayIntervalSec: intervalSec };
    }
    return { displayBars: aggregateBars(bars, fitted), displayIntervalSec: fitted };
  }, [bars, intervalSec, visibleWindow]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || displayBars.length === 0) return;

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
        secondsVisible: displayIntervalSec < 60,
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
      displayBars.map((b) => ({ time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close })),
    );

    // Snap each execution onto the bar it falls in — bars are bucketed to
    // displayIntervalSec (floor(time/interval)*interval), so a raw fill time landing
    // between buckets makes Lightweight Charts insert a phantom column for the
    // marker instead of drawing it on the candle where the fill happened.
    const toBucket = (t: number): UTCTimestamp =>
      (Math.floor(t / displayIntervalSec) * displayIntervalSec) as UTCTimestamp;
    const seriesMarkers: SeriesMarker<Time>[] = markers
      .map((m) => ({
        time: toBucket(m.time),
        position: m.side === 'buy' ? ('belowBar' as const) : ('aboveBar' as const),
        shape: m.side === 'buy' ? ('arrowUp' as const) : ('arrowDown' as const),
        color: cssVar(CHART_COLOR_CSS_VARS[markerColorRole(m.side, m.kind)]),
        text: hideExecutionLabels ? '' : `${m.qty}@${m.price}`,
      }))
      .sort((a, b) => (a.time as number) - (b.time as number));
    const markersApi = createSeriesMarkers(series, seriesMarkers);

    chartRef.current = chart;
    seriesRef.current = series;
    markersApiRef.current = markersApi;
    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      markersApiRef.current = null;
    };
  }, [displayBars, markers, theme, locale, timeZone, tickSize, displayIntervalSec, chartColors, hideExecutionLabels]);

  // In-place replay slicing: updates bars & markers without rebuilding the chart instance.
  useEffect(() => {
    const series = seriesRef.current;
    const markersApi = markersApiRef.current;
    if (!series || !markersApi || displayBars.length === 0) return;

    const toBucket = (t: number): UTCTimestamp =>
      (Math.floor(t / displayIntervalSec) * displayIntervalSec) as UTCTimestamp;
    const activeBars =
      replayCutoffTs != null ? displayBars.filter((b) => b.time <= replayCutoffTs) : displayBars;
    const activeMarkers =
      replayCutoffTs != null ? markers.filter((m) => m.time <= replayCutoffTs) : markers;

    series.setData(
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
          time: toBucket(m.time),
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
  }, [replayCutoffTs, displayBars, markers, displayIntervalSec, hideExecutionLabels]);

  // Apply the selected zoom window (kept separate so toggling doesn't rebuild the chart).
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !visibleWindow || displayBars.length === 0 || replayCutoffTs != null) return;
    const { from, to } = visibleWindow;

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
    visibleWindow,
    displayBars,
    markers,
    displayIntervalSec,
    theme,
    locale,
    timeZone,
    tickSize,
    chartColors,
    hideExecutionLabels,
  ]);

  return <div className="chart-container" ref={containerRef} />;
}
