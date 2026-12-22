import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { aggregateBars, effectiveChartIntervalSeconds, type TradeDetailDto } from '@trading-journal/shared';
import { tradeQuery, useTrade, useTrades } from '../hooks/queries';
import { useFormat } from '../hooks/useFormat';
import { useSettings } from '../state/SettingsContext';
import { usePrivacy } from '../state/PrivacyContext';
import { TradeChart } from '../components/TradeChart';
import { ChartReplayControls } from '../components/ChartReplayControls';
import { computeReplayBounds, type ReplaySpeed } from '../components/chartReplay';
import { BrandStamp } from '../components/BrandMark';
import { chartEmptyMessage } from '../components/chartEmpty';
import { IntervalSelector } from '../components/IntervalSelector';
import { TradeTagsHeader } from '../components/TradeTagsHeader';
import { SuggestTagsButton } from '../components/SuggestTagsButton';
import { TradeRiskCard } from '../components/TradeRiskCard';
import { TradePlaybookCard } from '../components/TradePlaybookCard';
import { BestTradeStar } from '../components/BestTradeStar';
import { PlanningToggle } from '../components/PlanningToggle';
import { ConfidencePicker } from '../components/ConfidencePicker';
import { TradeNotesCard } from '../components/TradeNotesCard';
import { TradeScreenshotsCard } from '../components/TradeScreenshotsCard';
import { AiInsightsPanel } from '../components/AiInsightsPanel';
import { Dash, DirectionBadge, MaskedPnl, OpenBadge, Pnl, StatusBadge } from '../components/values';
import { ErrorState, LoadingState } from '../components/states';
import { searchParamsToQuery } from './tradesQuery';
import { cx } from '../utils/cx';
import styles from './TradeDetailPage.module.css';

export function TradeDetailPage(): JSX.Element {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();

  const trade = useTrade(id);

  // Reuse the filtered list the user came from (already cached under the same key)
  // to walk prev/next without a refetch. Deep-linking just fetches it once.
  const list = useTrades(searchParamsToQuery(searchParams));
  const search = searchParams.toString();
  const ids = list.data?.map((tr) => tr.id) ?? [];
  const index = ids.indexOf(id);
  const prevId = index > 0 ? ids[index - 1] : undefined;
  const nextId = index >= 0 && index < ids.length - 1 ? ids[index + 1] : undefined;
  const goTo = (targetId: string) => navigate({ pathname: `/trades/${targetId}`, search });

  // Warm the cache for the neighbours so clicking prev/next renders instantly.
  useEffect(() => {
    for (const neighborId of [prevId, nextId]) {
      if (neighborId) void queryClient.prefetchQuery({ ...tradeQuery(neighborId), staleTime: 60_000 });
    }
  }, [prevId, nextId, queryClient]);

  // ← / → walk the filtered set, unless the user is typing in a form control.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest?.('input, select, textarea, [contenteditable="true"]')) return;
      if (e.key === 'ArrowLeft' && prevId) {
        e.preventDefault();
        navigate({ pathname: `/trades/${prevId}`, search });
      } else if (e.key === 'ArrowRight' && nextId) {
        e.preventDefault();
        navigate({ pathname: `/trades/${nextId}`, search });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prevId, nextId, search, navigate]);

  return (
    <div className="stack">
      <div className="row">
        <Link to={{ pathname: '/trades', search }} className="btn btn-sm">
          {t('detail.back')}
        </Link>
        {index >= 0 && (
          <>
            <div className="spacer" style={{ flex: 1 }} />
            <button className="btn btn-sm" disabled={!prevId} onClick={() => prevId && goTo(prevId)}>
              {t('detail.prev')}
            </button>
            <span className="muted">{t('detail.position', { current: index + 1, total: ids.length })}</span>
            <button className="btn btn-sm" disabled={!nextId} onClick={() => nextId && goTo(nextId)}>
              {t('detail.next')}
            </button>
          </>
        )}
      </div>
      {trade.isLoading ? (
        <LoadingState />
      ) : trade.isError || !trade.data ? (
        <ErrorState onRetry={() => void trade.refetch()} />
      ) : (
        <TradeDetail trade={trade.data} />
      )}
    </div>
  );
}

function TradeDetail({ trade }: { trade: TradeDetailDto }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { settings, update } = useSettings();
  const { maskAccount } = usePrivacy();
  const [view, setView] = useState<'trade' | 'session'>('trade');
  const [replayOpen, setReplayOpen] = useState(false);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState<ReplaySpeed>(4);
  const [replayCursor, setReplayCursor] = useState(0);
  const [hideOutcome, setHideOutcome] = useState(false);

  const { stats, marketData } = trade;
  const intervalSec = effectiveChartIntervalSeconds(settings.chartInterval, marketData.resolution);
  const bars = useMemo(() => aggregateBars(marketData.bars, intervalSec), [marketData.bars, intervalSec]);

  const replayBounds = useMemo(
    () => computeReplayBounds(bars, view === 'trade' ? marketData.tradeWindow : null),
    [bars, view, marketData.tradeWindow],
  );

  // Reset replay cleanly when switching trades, chart intervals, or trade/session scope.
  useEffect(() => {
    setReplayPlaying(false);
    setReplayCursor(replayBounds.startIndex);
  }, [trade.id, replayBounds.startIndex, replayBounds.endIndex]);

  const replayCutoffTs =
    replayOpen && bars.length > 0
      ? (bars[Math.min(replayBounds.endIndex, Math.max(replayBounds.startIndex, replayCursor))]?.time ?? null)
      : null;

  const toggleReplay = (): void => {
    if (replayOpen) {
      setReplayOpen(false);
      setReplayPlaying(false);
    } else {
      setReplayCursor(replayBounds.startIndex);
      setReplayPlaying(false);
      setReplayOpen(true);
    }
  };

  return (
    <div className={styles.tradeDetail}>
      <div className={cx('page-header', styles.tradeDetailHeader)}>
        <h1>{trade.contractSymbol}</h1>
        <DirectionBadge direction={stats.direction} />
        {stats.status === 'open' ? (
          <OpenBadge openQty={stats.openQty} />
        ) : (
          <StatusBadge status={stats.status} />
        )}
        {stats.flipped && <span className="badge badge-warning">{t('detail.flipped')}</span>}
        <span className="muted">{maskAccount(trade.accountIdentifier)}</span>
        <div className="spacer" style={{ flex: 1 }} />
        <div className="row" style={{ flexWrap: 'wrap' }} data-tour="trade-annotations">
          <PlanningToggle tradeId={trade.id} planning={trade.planning} />
          <ConfidencePicker tradeId={trade.id} confidence={trade.confidence} />
          {stats.status === 'closed' && <BestTradeStar tradeId={trade.id} bestOfDay={trade.bestOfDay} />}
          <TradeTagsHeader
            tradeId={trade.id}
            selected={trade.tags}
            decisionTags={trade.decisionAnnotations?.tags ?? []}
          />
          <SuggestTagsButton tradeId={trade.id} selectedTagIds={trade.tags.map((tg) => tg.id)} />
        </div>
      </div>

      <div className="detail-layout">
        <div className="detail-main">
          <div className={cx('card', styles.tradeDetailChart)}>
            <div className="card-header">
              <h2>{t('detail.chart.title')}</h2>
              <div className="spacer" style={{ flex: 1 }} />
              {marketData.bars.length > 0 && (
                <div className="row">
                  <IntervalSelector value={settings.chartInterval} onChange={(k) => void update({ chartInterval: k })} />
                  <div className="segmented">
                    <button className={view === 'trade' ? 'active' : ''} onClick={() => setView('trade')}>
                      {t('detail.chart.tradeWindow')}
                    </button>
                    <button className={view === 'session' ? 'active' : ''} onClick={() => setView('session')}>
                      {t('detail.chart.fullSession')}
                    </button>
                  </div>
                  <button
                    type="button"
                    className={cx('btn btn-sm', replayOpen && 'btn-primary')}
                    onClick={toggleReplay}
                  >
                    {replayOpen ? t('replay.active') : t('replay.button')}
                  </button>
                </div>
              )}
            </div>
            <div className="card-body">
              {marketData.bars.length > 0 ? (
                <>
                  {replayOpen && (
                    <ChartReplayControls
                      bars={bars}
                      markers={trade.markers}
                      bounds={replayBounds}
                      cursorIndex={replayCursor}
                      playing={replayPlaying}
                      speed={replaySpeed}
                      locale={settings.locale}
                      timeZone={settings.displayTimezone}
                      tradeWindow={marketData.tradeWindow}
                      hideOutcome={hideOutcome}
                      onHideOutcomeChange={setHideOutcome}
                      onCursorChange={setReplayCursor}
                      onPlayingChange={setReplayPlaying}
                      onSpeedChange={setReplaySpeed}
                      onExit={() => {
                        setReplayOpen(false);
                        setReplayPlaying(false);
                      }}
                    />
                  )}
                  <TradeChart
                    bars={bars}
                    markers={trade.markers}
                    tradeWindow={marketData.tradeWindow}
                    sessionWindow={marketData.sessionWindow}
                    view={view}
                    tickSize={stats.tickSize}
                    intervalSec={intervalSec}
                    theme={settings.theme}
                    locale={settings.locale}
                    timeZone={settings.displayTimezone}
                    chartColors={settings.chartColors}
                    replayCutoffTs={replayCutoffTs}
                  />
                  <div className="chart-attribution-bar">
                    <BrandStamp />
                    <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">
                      {t('detail.chart.attribution')}
                    </a>
                  </div>
                </>
              ) : (
                <div className="chart-empty">{chartEmptyMessage(marketData.status, t)}</div>
              )}
            </div>
          </div>

          <div
            className="card"
            style={replayOpen && hideOutcome ? { filter: 'blur(7px)', userSelect: 'none' } : undefined}
          >
            <div className="card-header">
              <h2>{t('detail.stats.title')}</h2>
            </div>
            <div className="card-body">
              <div className="stat-grid">
                <Stat label={t('detail.stats.qtyTotal')} value={String(stats.qtyTotal)} />
                <Stat label={t('detail.stats.executions')} value={String(stats.numExecutions)} />
                <Stat label={t('detail.stats.entries')} value={String(stats.numEntries)} />
                <Stat label={t('detail.stats.exits')} value={String(stats.numExits)} />
                <Stat label={t('detail.stats.avgEntry')} value={f.price(stats.avgEntry)} />
                <Stat
                  label={t('detail.stats.avgExit')}
                  value={stats.avgExit !== null ? f.price(stats.avgExit) : '—'}
                />
                <Stat
                  label={t('detail.stats.grossPnl')}
                  node={<Pnl value={stats.grossPnl} currency={stats.currency} />}
                />
                <Stat
                  label={t('detail.stats.netPnl')}
                  node={
                    stats.hasCommissionData ? (
                      <Pnl value={stats.netPnl} currency={stats.currency} />
                    ) : (
                      <span className="subtle">{t('detail.stats.noCommission')}</span>
                    )
                  }
                />
                <Stat
                  label={t('detail.stats.commissions')}
                  node={
                    stats.hasCommissionData ? (
                      <MaskedPnl>
                        <span className={stats.totalCommission + stats.totalFees > 0 ? 'pnl-negative' : undefined}>
                          {f.currency(-(stats.totalCommission + stats.totalFees), stats.currency)}
                          {stats.totalFees > 0 && (
                            <span className="subtle">
                              {' '}
                              · {t('detail.stats.feesPart', { amount: f.currency(stats.totalFees, stats.currency) })}
                            </span>
                          )}
                        </span>
                      </MaskedPnl>
                    ) : (
                      <span className="subtle">{t('detail.stats.noCommission')}</span>
                    )
                  }
                />
                <Stat
                  label={t('detail.stats.points')}
                  node={<Pnl value={stats.pnlPoints} />}
                />
                <Stat
                  label={t('detail.stats.ticks')}
                  node={<Pnl value={stats.pnlTicks} />}
                />
                <Stat
                  label={t('detail.stats.duration')}
                  value={stats.durationSec !== null ? f.duration(stats.durationSec) : '—'}
                />
                <Stat
                  label={t('detail.stats.mfe')}
                  node={
                    stats.mfePoints !== null ? (
                      <MaskedPnl>
                        <span className="pnl-positive">
                          {f.number(stats.mfePoints)}
                          {stats.mfeUsd !== null && <span className="subtle"> · {f.currency(stats.mfeUsd, stats.currency)}</span>}
                        </span>
                      </MaskedPnl>
                    ) : (
                      <Dash />
                    )
                  }
                />
                <Stat
                  label={t('detail.stats.mae')}
                  node={
                    stats.maePoints !== null ? (
                      <MaskedPnl>
                        <span className="pnl-negative">
                          {f.number(stats.maePoints)}
                          {stats.maeUsd !== null && <span className="subtle"> · {f.currency(-stats.maeUsd, stats.currency)}</span>}
                        </span>
                      </MaskedPnl>
                    ) : (
                      <Dash />
                    )
                  }
                />
                <Stat
                  label={t('detail.stats.mfeEff')}
                  value={stats.mfeEfficiency !== null ? f.percent(stats.mfeEfficiency) : '—'}
                />
                <Stat
                  label={t('detail.stats.giveBack')}
                  node={
                    stats.giveBackPoints !== null ? (
                      <MaskedPnl>
                        <span className={stats.giveBackUsd && stats.giveBackUsd > 0 ? 'pnl-negative' : undefined}>
                          {f.number(stats.giveBackPoints)}
                          {stats.giveBackUsd !== null && <span className="subtle"> · {f.currency(-stats.giveBackUsd, stats.currency)}</span>}
                        </span>
                      </MaskedPnl>
                    ) : (
                      <Dash />
                    )
                  }
                />
                <Stat
                  label={t('detail.stats.heatRatio')}
                  value={stats.heatRatio !== null ? f.number(stats.heatRatio) : '—'}
                />
                <Stat
                  label={t('detail.stats.bestExit')}
                  node={
                    stats.bestExitPoints !== null ? (
                      <MaskedPnl>
                        <span className="pnl-positive">
                          {f.number(stats.bestExitPoints)}
                          {stats.bestExitUsd !== null && <span className="subtle"> · {f.currency(stats.bestExitUsd, stats.currency)}</span>}
                        </span>
                      </MaskedPnl>
                    ) : (
                      <Dash />
                    )
                  }
                />
                <Stat
                  label={t('detail.stats.postExitMfe')}
                  node={
                    stats.postExitMfePoints != null ? (
                      <MaskedPnl>
                        <span className="pnl-positive">
                          {f.number(stats.postExitMfePoints)}
                          {stats.postExitMfeUsd != null && (
                            <span className="subtle"> · {f.currency(stats.postExitMfeUsd, stats.currency)}</span>
                          )}
                        </span>
                        {stats.postExitMfeAtUtc && (
                          <span className="subtle" style={{ display: 'block', fontSize: '0.75rem' }}>
                            {t('postExit.peakAt', { time: f.time(stats.postExitMfeAtUtc) })}
                          </span>
                        )}
                        {stats.postExitStoppedOut && stats.postExitStopPrice != null && (
                          <span className="subtle" style={{ display: 'block', fontSize: '0.75rem' }}>
                            {t('postExit.stoppedAt', { price: f.price(stats.postExitStopPrice) })}
                          </span>
                        )}
                        {!stats.postExitStoppedOut &&
                          stats.postExitCutoffUtc &&
                          Date.parse(stats.postExitCutoffUtc) > Date.now() && (
                            <span className="subtle" style={{ display: 'block', fontSize: '0.75rem' }}>
                              {t('postExit.trackingUntil', { time: f.time(stats.postExitCutoffUtc) })}
                            </span>
                          )}
                      </MaskedPnl>
                    ) : (
                      <Dash />
                    )
                  }
                />
                <Stat
                  label={t('detail.stats.postExitMae')}
                  node={
                    stats.postExitMaePoints != null ? (
                      <MaskedPnl>
                        <span className="pnl-negative">
                          {f.number(stats.postExitMaePoints)}
                          {stats.postExitMaeUsd != null && (
                            <span className="subtle"> · {f.currency(-stats.postExitMaeUsd, stats.currency)}</span>
                          )}
                        </span>
                      </MaskedPnl>
                    ) : (
                      <Dash />
                    )
                  }
                />
              </div>
            </div>
          </div>

          <TradeRiskCard trade={trade} />

          <TradePlaybookCard trade={trade} />

          <div className="card">
            <div className="card-header">
              <h2>{t('detail.exec.title')}</h2>
            </div>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>{t('detail.exec.time')}</th>
                    <th>{t('detail.exec.side')}</th>
                    <th className="num">{t('detail.exec.qty')}</th>
                    <th className="num">{t('detail.exec.price')}</th>
                    <th className="num">{t('detail.exec.position')}</th>
                    <th className="num">{t('detail.exec.commission')}</th>
                  </tr>
                </thead>
                <tbody>
                  {trade.executions.map((e) => (
                    <tr key={e.id}>
                      <td>{f.time(e.execTimeUtc)}</td>
                      <td>{t(`side.${e.side}`)}</td>
                      <td className="num">{e.qty}</td>
                      <td className="num">{f.price(e.price)}</td>
                      <td className="num">{e.runningPosition}</td>
                      <td className="num">
                        {e.commission !== null ? <MaskedPnl>{f.currency(-e.commission, stats.currency)}</MaskedPnl> : <Dash />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <aside className="detail-side" data-tour="trade-side">
          <TradeScreenshotsCard
            tradeId={trade.id}
            screenshots={trade.screenshots}
            siblingScreenshots={trade.decisionAnnotations?.screenshots ?? []}
          />
          <TradeNotesCard
            tradeId={trade.id}
            notes={trade.notes}
            siblingNotes={trade.decisionAnnotations?.notes ?? []}
          />
          <AiInsightsPanel
            scopeType="trade"
            scopeKey={trade.id}
            params={{}}
            screenshotCount={trade.screenshots.length}
          />
        </aside>
      </div>
    </div>
  );
}

function Stat({ label, value, node }: { label: string; value?: string; node?: JSX.Element }): JSX.Element {
  return (
    <div className="stat">
      <span className="label">{label}</span>
      <span className="value">{node ?? value}</span>
    </div>
  );
}

