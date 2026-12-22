import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { BarDto, ChartMarkerDto } from '@trading-journal/shared';
import {
  findBarIndexAtOrBefore,
  findPrevNextMarkerTs,
  REPLAY_SPEEDS,
  type ReplayBounds,
  type ReplaySpeed,
} from './chartReplay';
import styles from './ChartReplayControls.module.css';

export interface ChartReplayControlsProps {
  bars: readonly BarDto[];
  markers: readonly ChartMarkerDto[];
  bounds: ReplayBounds;
  cursorIndex: number;
  playing: boolean;
  speed: ReplaySpeed;
  locale: string;
  timeZone: string;
  /** Optional trade entry/exit timestamps (shows Entry / Exit jump pills on Trade Detail). */
  tradeWindow?: { from: number; to: number | null } | null;
  /** Optional blind-review toggle (hides outcome stats while replaying). */
  hideOutcome?: boolean;
  onHideOutcomeChange?: (hide: boolean) => void;
  onCursorChange: (nextIndex: number) => void;
  onPlayingChange: (playing: boolean) => void;
  onSpeedChange: (speed: ReplaySpeed) => void;
  onExit: () => void;
}

const BASE_BAR_INTERVAL_MS = 800;

export function ChartReplayControls({
  bars,
  markers,
  bounds,
  cursorIndex,
  playing,
  speed,
  locale,
  timeZone,
  tradeWindow,
  hideOutcome,
  onHideOutcomeChange,
  onCursorChange,
  onPlayingChange,
  onSpeedChange,
  onExit,
}: ChartReplayControlsProps): JSX.Element | null {
  const { t } = useTranslation();
  const clampedIdx = Math.min(bounds.endIndex, Math.max(bounds.startIndex, cursorIndex));
  const currentBar = bars[clampedIdx];
  const totalSteps = Math.max(1, bounds.endIndex - bounds.startIndex + 1);
  const currentStep = clampedIdx - bounds.startIndex + 1;

  // Advance replay cursor at the chosen speed; pause automatically if the tab hides.
  useEffect(() => {
    if (!playing) return;
    if (clampedIdx >= bounds.endIndex) {
      onPlayingChange(false);
      return;
    }
    const tickMs = Math.max(30, Math.round(BASE_BAR_INTERVAL_MS / speed));
    const id = window.setInterval(() => {
      if (document.visibilityState === 'hidden') {
        onPlayingChange(false);
        return;
      }
      onCursorChange(Math.min(bounds.endIndex, clampedIdx + 1));
    }, tickMs);
    return () => window.clearInterval(id);
  }, [playing, clampedIdx, bounds.endIndex, speed, onCursorChange, onPlayingChange]);

  // Spacebar toggles play/pause while replay is open (unless typing in an input).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest?.('input, select, textarea, button, a, [contenteditable="true"]')) return;
      e.preventDefault();
      if (clampedIdx >= bounds.endIndex) {
        onCursorChange(bounds.startIndex);
        onPlayingChange(true);
      } else {
        onPlayingChange(!playing);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [playing, clampedIdx, bounds.startIndex, bounds.endIndex, onCursorChange, onPlayingChange]);

  const timeLabel = useMemo(() => {
    if (!currentBar) return '—';
    return new Intl.DateTimeFormat(locale, {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(currentBar.time * 1000));
  }, [currentBar, locale, timeZone]);

  const { prevTs, nextTs } = useMemo(
    () => (currentBar ? findPrevNextMarkerTs(markers, currentBar.time) : { prevTs: null, nextTs: null }),
    [markers, currentBar],
  );

  if (bars.length === 0) return null;

  const jumpToTs = (ts: number): void => {
    onPlayingChange(false);
    const idx = findBarIndexAtOrBefore(bars, ts);
    onCursorChange(Math.min(bounds.endIndex, Math.max(bounds.startIndex, idx)));
  };

  return (
    <div className={styles.bar} role="region" aria-label={t('replay.toolbarLabel')}>
      <div className={styles.controls}>
        <button
          type="button"
          className="btn btn-sm"
          title={t('replay.restart')}
          onClick={() => {
            onPlayingChange(false);
            onCursorChange(bounds.startIndex);
          }}
        >
          ⏮
        </button>
        <button
          type="button"
          className="btn btn-sm"
          title={t('replay.stepBack')}
          disabled={clampedIdx <= bounds.startIndex}
          onClick={() => {
            onPlayingChange(false);
            onCursorChange(Math.max(bounds.startIndex, clampedIdx - 1));
          }}
        >
          ◀
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          onClick={() => {
            if (!playing && clampedIdx >= bounds.endIndex) {
              onCursorChange(bounds.startIndex);
              onPlayingChange(true);
            } else {
              onPlayingChange(!playing);
            }
          }}
        >
          {playing ? t('replay.pause') : t('replay.play')}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          title={t('replay.stepForward')}
          disabled={clampedIdx >= bounds.endIndex}
          onClick={() => {
            onPlayingChange(false);
            onCursorChange(Math.min(bounds.endIndex, clampedIdx + 1));
          }}
        >
          ▶
        </button>
      </div>

      <div className="segmented" aria-label={t('replay.speed')}>
        {REPLAY_SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            className={speed === s ? 'active' : ''}
            onClick={() => onSpeedChange(s)}
          >
            {s}×
          </button>
        ))}
      </div>

      <div className={styles.scrubberWrap}>
        <input
          type="range"
          className={styles.scrubber}
          min={bounds.startIndex}
          max={bounds.endIndex}
          value={clampedIdx}
          aria-label={t('replay.scrubber')}
          onChange={(e) => {
            onPlayingChange(false);
            onCursorChange(Number(e.target.value));
          }}
        />
        <span className={styles.timeReadout}>
          {timeLabel} · {currentStep}/{totalSteps}
        </span>
      </div>

      <div className={styles.controls}>
        {tradeWindow ? (
          <>
            <button type="button" className="btn btn-sm" onClick={() => jumpToTs(tradeWindow.from)}>
              {t('replay.jumpEntry')}
            </button>
            {tradeWindow.to != null && (
              <button type="button" className="btn btn-sm" onClick={() => jumpToTs(tradeWindow.to!)}>
                {t('replay.jumpExit')}
              </button>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn btn-sm"
              disabled={prevTs === null}
              onClick={() => prevTs !== null && jumpToTs(prevTs)}
            >
              {t('replay.prevFill')}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={nextTs === null}
              onClick={() => nextTs !== null && jumpToTs(nextTs)}
            >
              {t('replay.nextFill')}
            </button>
          </>
        )}
      </div>

      {onHideOutcomeChange && (
        <label className={styles.blindToggle}>
          <input
            type="checkbox"
            checked={Boolean(hideOutcome)}
            onChange={(e) => onHideOutcomeChange(e.target.checked)}
          />
          <span>{t('replay.hideOutcome')}</span>
        </label>
      )}

      <button type="button" className="btn btn-sm" onClick={onExit}>
        {t('replay.exit')}
      </button>
    </div>
  );
}
