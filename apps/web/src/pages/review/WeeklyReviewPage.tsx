import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  GOAL_OUTCOMES,
  addDaysYmd,
  type GoalOutcome,
  type UpsertWeeklyReviewDto,
  type WeeklyReviewDto,
  type WeeklySetupDto,
} from '@trading-journal/shared';
import { api, ApiRequestError } from '../../api/client';
import { useFormat } from '../../hooks/useFormat';
import { useSettings } from '../../state/SettingsContext';
import { useToast } from '../../state/ToastContext';
import { Stat } from '../../components/Stat';
import { Pnl } from '../../components/values';
import { PNL_MASK, usePrivacy } from '../../state/PrivacyContext';
import { AiInsightsPanel } from '../../components/AiInsightsPanel';
import { ErrorState, LoadingState } from '../../components/states';
import { cx } from '../../utils/cx';
import styles from './WeeklyReviewPage.module.css';
import { InfoTip } from '../../components/InfoTip';
import { AutoTextarea } from '../../components/AutoTextarea';

/** A ▲/▼ delta chip, coloured by whether the move is favourable. Hidden when flat/absent. */
function DeltaBadge({
  delta,
  higherBetter,
  format,
}: {
  delta: number | null;
  higherBetter: boolean;
  format: (n: number) => string;
}): JSX.Element | null {
  if (delta === null || delta === 0) return null;
  const good = higherBetter ? delta > 0 : delta < 0;
  // Strip any leading '+' from currency formatters (signDisplay: 'exceptZero') since ▲/▼ already shows direction.
  const text = format(Math.abs(delta)).replace(/^\+/, '');
  return (
    <span className={cx(styles.delta, good ? styles.deltaGood : styles.deltaBad)}>
      {delta > 0 ? '▲' : '▼'} {text}
    </span>
  );
}

const GOAL_PILL_CLASS: Record<GoalOutcome, string | undefined> = {
  met: styles.pillMet,
  partial: styles.pillPartial,
  missed: styles.pillMissed,
};

export function WeeklyReviewPage(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { settings } = useSettings();
  const { hidePnl } = usePrivacy();
  const qc = useQueryClient();
  // undefined ⇒ the current week; a week-start (or any date in a week) selects a past week.
  const [weekParam, setWeekParam] = useState<string | undefined>(undefined);

  const q = useQuery({
    queryKey: ['weekly', weekParam ?? 'current'],
    queryFn: () => api.getWeeklyReview(weekParam),
  });
  const refresh = (): void => void qc.invalidateQueries({ queryKey: ['weekly'] });

  if (q.isLoading) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState onRetry={() => q.refetch()} />;

  const w = q.data;
  const cur = w.currency ?? 'USD';
  const weekEnd = addDaysYmd(w.weekStart, 6);
  const closed = w.closedAt != null;

  // Deltas vs last week — shown only when last week actually traded (a real baseline).
  const base = w.lastWeek.tradeCount > 0;
  const pfDelta = w.thisWeek.profitFactor != null && w.lastWeek.profitFactor != null
    ? w.thisWeek.profitFactor - w.lastWeek.profitFactor
    : null;
  const procDelta = w.thisWeek.avgExecutionScore != null && w.lastWeek.avgExecutionScore != null
    ? w.thisWeek.avgExecutionScore - w.lastWeek.avgExecutionScore
    : null;

  return (
    <div className="stack">
      {/* Week navigation + sign-off */}
      <div className={cx('card', styles.head)} data-tour="weekly-head">
        <div className={styles.weekNav}>
          <button className="btn btn-sm" onClick={() => setWeekParam(addDaysYmd(w.weekStart, -7))}>
            ‹ {t('weekly.prevWeek')}
          </button>
          <div className={styles.weekLabel}>
            <strong>{w.weekStart}</strong>
            <span className="subtle"> → {weekEnd}</span>
          </div>
          <button className="btn btn-sm" onClick={() => setWeekParam(addDaysYmd(w.weekStart, 7))}>
            {t('weekly.nextWeek')} ›
          </button>
          <button className="btn btn-sm" onClick={() => setWeekParam(undefined)}>
            {t('weekly.thisWeek')}
          </button>
        </div>
        <span className="spacer" style={{ flex: 1 }} />
        <span className="subtle">{t('weekly.tradingDays', { count: w.tradingDays })}</span>
        {closed ? (
          <button className="btn btn-sm" onClick={() => api.setWeeklyClosed(w.weekStart, false).then(refresh)}>
            {t('weekly.reopen')}
          </button>
        ) : (
          <button className="btn btn-sm btn-primary" onClick={() => api.setWeeklyClosed(w.weekStart, true).then(refresh)}>
            {t('weekly.close')}
          </button>
        )}
      </div>

      {closed && <div className={cx('card', styles.closedBanner)}>✓ {t('weekly.closed')}</div>}

      {/* This-week-vs-last-week metrics */}
      <div className="card" data-tour="weekly-metrics">
        <div className="card-header">
          <h2>{t('weekly.metrics.title')} <InfoTip k="info.review.weekly.metrics" /></h2>
          {base && <span className="subtle">{t('weekly.vsLastWeek')}</span>}
        </div>
        <div className="card-body">
          <div className={styles.metricsGrid}>
            <Stat
              label={t('weekly.metric.net')}
              node={
                <span className={styles.metricValue}>
                  <Pnl value={w.thisWeek.netPnl} currency={cur} />
                  {base && <DeltaBadge delta={w.thisWeek.netPnl - w.lastWeek.netPnl} higherBetter format={(n) => (hidePnl ? PNL_MASK : f.currency(n, cur))} />}
                </span>
              }
            />
            <Stat
              label={t('weekly.metric.process')}
              node={
                <span className={styles.metricValue}>
                  {w.thisWeek.avgExecutionScore ?? '—'}
                  <DeltaBadge delta={procDelta} higherBetter format={(n) => f.number(n, 0)} />
                </span>
              }
            />
            <Stat
              label={t('weekly.metric.winRate')}
              node={
                <span className={styles.metricValue}>
                  {f.percent(w.thisWeek.winRate)}
                  {base && <DeltaBadge delta={w.thisWeek.winRate - w.lastWeek.winRate} higherBetter format={(n) => f.percent(n)} />}
                </span>
              }
            />
            <Stat
              label={t('weekly.metric.profitFactor')}
              node={
                <span className={styles.metricValue}>
                  {w.thisWeek.profitFactor != null ? f.number(w.thisWeek.profitFactor, 2) : '—'}
                  <DeltaBadge delta={pfDelta} higherBetter format={(n) => f.number(n, 2)} />
                </span>
              }
            />
            <Stat
              label={t('weekly.metric.expectancy')}
              node={
                <span className={styles.metricValue}>
                  <Pnl value={w.thisWeek.expectancy} currency={cur} />
                  {base && <DeltaBadge delta={w.thisWeek.expectancy - w.lastWeek.expectancy} higherBetter format={(n) => (hidePnl ? PNL_MASK : f.currency(n, cur))} />}
                </span>
              }
            />
            <Stat
              label={t('weekly.metric.trades')}
              node={
                <span className={styles.metricValue}>
                  {f.number(w.thisWeek.tradeCount)}
                  {base && <DeltaBadge delta={w.thisWeek.tradeCount - w.lastWeek.tradeCount} higherBetter={false} format={(n) => f.number(n)} />}
                </span>
              }
            />
          </div>
        </div>
      </div>

      {/* Goal-grade tally + best/worst setup */}
      <div className={styles.twoCol}>
        <div className="card">
          <div className="card-header">
            <h2>{t('weekly.goals.title')} <InfoTip k="info.review.weekly.goals" /></h2>
          </div>
          <div className="card-body">
            <div className={styles.tally}>
              <span className={cx(styles.tallyItem, styles.pillMet)}>{t('weekly.goal.met')} {w.goalTally.met}</span>
              <span className={cx(styles.tallyItem, styles.pillPartial)}>{t('weekly.goal.partial')} {w.goalTally.partial}</span>
              <span className={cx(styles.tallyItem, styles.pillMissed)}>{t('weekly.goal.missed')} {w.goalTally.missed}</span>
            </div>
          </div>
        </div>
        <div className="card">
          <div className="card-header">
            <h2>{t('weekly.setups.title')} <InfoTip k="info.review.weekly.setups" /></h2>
          </div>
          <div className="card-body">
            <SetupRow label={t('weekly.setups.best')} setup={w.bestSetup} cur={cur} />
            <SetupRow label={t('weekly.setups.worst')} setup={w.worstSetup} cur={cur} />
            {!w.bestSetup && <p className="subtle">{t('weekly.setups.empty')}</p>}
          </div>
        </div>
      </div>

      {/* The editable loop: grade last week's focus, set this week's, jot notes. */}
      <WeeklyEditor w={w} onSaved={refresh} />

      {/* AI weekly digest — grounded on the same figures shown above. */}
      {settings.aiConfigured && (
        <div className="card">
          <div className="card-header">
            <h2>{t('weekly.ai.title')} <InfoTip k="info.review.weekly.ai" /></h2>
            <span className="subtle">{t('weekly.ai.subtitle')}</span>
          </div>
          <div className="card-body">
            <AiInsightsPanel scopeType="week" scopeKey={w.weekStart} params={{}} />
          </div>
        </div>
      )}
    </div>
  );
}

/** One best/worst setup line. */
function SetupRow({ label, setup, cur }: { label: string; setup: WeeklySetupDto | null; cur: string }): JSX.Element | null {
  const { t } = useTranslation();
  const f = useFormat();
  const { hidePnl } = usePrivacy();
  if (!setup) return null;
  return (
    <div className={styles.setupRow}>
      <span className={styles.setupLabel}>{label}</span>
      <span className={styles.setupName}>{setup.label}</span>
      <span className={styles.setupMeta}>
        <Pnl value={setup.netPnl} currency={cur} /> ·{' '}
        {t('weekly.setups.expectancy', { value: hidePnl ? PNL_MASK : f.currency(setup.expectancy, cur) })} ·{' '}
        {t('weekly.setups.trades', { count: setup.tradeCount })}
      </span>
    </div>
  );
}

/**
 * The editable weekly loop: grade LAST week's focus (pills, save on click), set THIS
 * week's focus and free notes (textareas, save on blur). All three write through the
 * one weekly upsert. Local state reseeds when the selected week changes.
 */
function WeeklyEditor({ w, onSaved }: { w: WeeklyReviewDto; onSaved: () => void }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { push } = useToast();
  const [focus, setFocus] = useState(w.focus ?? '');
  const [notes, setNotes] = useState(w.notes ?? '');

  useEffect(() => {
    setFocus(w.focus ?? '');
    setNotes(w.notes ?? '');
  }, [w.weekStart, w.focus, w.notes]);

  const save = useMutation({
    mutationFn: (body: UpsertWeeklyReviewDto) => api.upsertWeeklyReview(w.weekStart, body),
    onSuccess: onSaved,
    onError: (err) => push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const grade = w.focusGrade;
  const saveField = (field: 'focus' | 'notes', value: string, current: string | null): void => {
    const next = value.trim();
    if (next === (current ?? '')) return; // unchanged — skip the write
    save.mutate({ [field]: next || null });
  };

  return (
    <div className="card" data-tour="weekly-editor">
      <div className="card-body stack">
        {/* Grade last week's focus — the weekly loop close. */}
        <div className="field">
          <span className={styles.editorHeading}>{t('weekly.priorFocus.title')}</span>
          {w.priorFocus ? (
            <>
              <p className={styles.priorFocus}>“{w.priorFocus}”</p>
              <div className={styles.pillRow} role="radiogroup" aria-label={t('weekly.priorFocus.title')}>
                {GOAL_OUTCOMES.map((o) => (
                  <button
                    key={o}
                    type="button"
                    role="radio"
                    aria-checked={grade === o}
                    className={cx(styles.pill, grade === o && GOAL_PILL_CLASS[o])}
                    disabled={save.isPending}
                    onClick={() => save.mutate({ focusGrade: grade === o ? null : o })}
                  >
                    {t(`weekly.goal.${o}`)}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <p className="subtle">{t('weekly.priorFocus.none')}</p>
          )}
        </div>

        {/* This week's focus — pre-populates each day's Cockpit intention. */}
        <div className="field">
          <label htmlFor="wk-focus" className={styles.editorHeading}>{t('weekly.focus.title')}</label>
          <p className="subtle">{t('weekly.focus.subtitle')}</p>
          <AutoTextarea
            id="wk-focus"
            className="input"
            rows={2}
            value={focus}
            onChange={(e) => setFocus(e.target.value)}
            onBlur={() => saveField('focus', focus, w.focus)}
            placeholder={t('weekly.focus.placeholder')}
          />
        </div>

        {/* Free weekly reflection. */}
        <div className="field">
          <label htmlFor="wk-notes" className={styles.editorHeading}>{t('weekly.notes.title')}</label>
          <AutoTextarea
            id="wk-notes"
            className="input"
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            onBlur={() => saveField('notes', notes, w.notes)}
            placeholder={t('weekly.notes.placeholder')}
          />
        </div>
      </div>
    </div>
  );
}
