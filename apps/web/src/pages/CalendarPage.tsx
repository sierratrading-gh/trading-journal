import { useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { monthGridDates, shiftMonth, tradingDateInTz, type CalendarDayCellDto } from '@trading-journal/shared';
import { useAccounts, useCalendarMonth } from '../hooks/queries';
import { useFormat } from '../hooks/useFormat';
import { useSettings } from '../state/SettingsContext';
import { AccountMultiSelect } from '../components/AccountMultiSelect';
import { BrandStamp } from '../components/BrandMark';
import { CockpitPnl, rTotalTitle } from '../components/values';
import { ErrorState } from '../components/states';
import { ACCOUNTS_NONE } from './tradesQuery';
import { cx } from '../utils/cx';
import styles from './calendar.module.css';

export function CalendarPage(): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { settings } = useSettings();
  const [searchParams, setSearchParams] = useSearchParams();

  const tz = settings.displayTimezone;
  const today = tradingDateInTz(Date.now(), tz);
  const weekStart: 0 | 1 = settings.locale === 'es' ? 1 : 0;

  const month = searchParams.get('month') || today.slice(0, 7);
  // Account selection: absent ⇒ all (default), `none` ⇒ explicit none (empty grid),
  // else the listed subset.
  const accountsParam = searchParams.get('accounts');
  const noneSelected = accountsParam === ACCOUNTS_NONE;
  const accountIds = noneSelected
    ? []
    : (accountsParam ?? '').split(',').map((s) => s.trim()).filter(Boolean);

  const accounts = useAccounts();
  const monthData = useCalendarMonth(month, accountIds, weekStart, !noneSelected);

  // No account filter means "all accounts" (the API treats an empty list as all),
  // so the picker shows every account ticked by default; explicit "none" shows none.
  const allIds = (accounts.data ?? []).map((a) => a.id);
  const effectiveSelected = noneSelected ? [] : accountIds.length ? accountIds : allIds;

  const gridDates = useMemo(() => monthGridDates(month, weekStart), [month, weekStart]);
  const sampleDate = useMemo(
    () =>
      today.slice(0, 7) === month && gridDates.includes(today)
        ? today
        : gridDates.find((d) => d.slice(0, 7) === month),
    [gridDates, month, today],
  );
  // Whole-week rows for the grid: 7 day cells + a trailing week-total box each.
  const weeks = useMemo(() => {
    const rows: string[][] = [];
    for (let i = 0; i < gridDates.length; i += 7) rows.push(gridDates.slice(i, i + 7));
    return rows;
  }, [gridDates]);
  const cellByDate = useMemo(() => {
    const map = new Map<string, CalendarDayCellDto>();
    // A disabled (none-selected) query retains its last result; ignore it so the grid
    // shows no P/L rather than the previously-selected accounts' numbers.
    if (noneSelected) return map;
    for (const d of monthData.data?.days ?? []) map.set(d.date, d);
    return map;
  }, [monthData.data, noneSelected]);

  const setParams = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setSearchParams(next, { replace: true });
  };

  const setAccounts = (ids: string[]) => {
    // "All" collapses to no param (absence = all accounts, the clean/shareable
    // default); explicit "none" becomes the `none` sentinel so the grid empties and a
    // single account is one tick away.
    const allSelected = allIds.length > 0 && ids.length >= allIds.length;
    setParams({
      accounts: allSelected ? undefined : ids.length === 0 ? ACCOUNTS_NONE : [...ids].sort().join(','),
    });
  };

  const openDay = (date: string) => {
    const params = new URLSearchParams({ month });
    if (accountIds.length) params.set('accounts', [...accountIds].sort().join(','));
    navigate({ pathname: `/calendar/${date}`, search: params.toString() });
  };

  const monthLabel = new Intl.DateTimeFormat(settings.locale, { timeZone: 'UTC', year: 'numeric', month: 'long' })
    .format(new Date(`${month}-01T00:00:00Z`));
  const weekdayNames = gridDates.slice(0, 7).map((d) =>
    new Intl.DateTimeFormat(settings.locale, { timeZone: 'UTC', weekday: 'short' }).format(new Date(`${d}T00:00:00Z`)),
  );
  const currency = monthData.data?.currency ?? undefined;

  return (
    <div>
      <div className="page-header">
        <h1>{t('calendar.title')}</h1>
        {!noneSelected && monthData.data && (
          <span className="muted">
            {t('calendar.monthTotal')}:{' '}
            <CockpitPnl
              value={monthData.data.totalNetPnl}
              currency={currency}
              r={monthData.data.totalR ?? null}
              rEstimated={(monthData.data.totalEstimatedTrades ?? 0) > 0}
              rTitle={rTotalTitle(t, monthData.data.totalEstimatedTrades ?? 0)}
            />
            {' · '}
            {t('trades.count', { count: monthData.data.totalTrades })}
          </span>
        )}
      </div>

      <div className="toolbar">
        <div className="field">
          <label>{t('calendar.filters.accounts')}</label>
          <AccountMultiSelect
            accounts={accounts.data ?? []}
            selected={effectiveSelected}
            onChange={setAccounts}
            emptyLabel={t('calendar.filters.allAccounts')}
          />
        </div>
        <div className="spacer" style={{ flex: 1 }} />
        <div className={styles.calendarNav}>
          <button className="btn btn-sm" onClick={() => setParams({ month: shiftMonth(month, -1) })}>
            ‹
          </button>
          <button className="btn btn-sm" onClick={() => setParams({ month: today.slice(0, 7) })}>
            {t('calendar.today')}
          </button>
          <span className={styles.calendarMonthLabel}>{monthLabel}</span>
          <button className="btn btn-sm" onClick={() => setParams({ month: shiftMonth(month, 1) })}>
            ›
          </button>
        </div>
      </div>

      <div className="card">
        {monthData.isError ? (
          <ErrorState onRetry={() => void monthData.refetch()} />
        ) : (
          <div className={styles.calendarGrid} data-tour="calendar-grid">
            {weekdayNames.map((name, i) => (
              <div key={`h-${i}`} className={styles.calendarWeekday}>
                {name}
              </div>
            ))}
            <div className={styles.calendarWeekday}>{t('calendar.week.header')}</div>
            {weeks.map((weekDates, weekIdx) => (
              <WeekRow
                key={weekDates[0]}
                dates={weekDates}
                month={month}
                today={today}
                sampleDate={sampleDate}
                isFirstWeek={weekIdx === 0}
                cellByDate={cellByDate}
                currency={currency}
                onOpenDay={openDay}
              />
            ))}
          </div>
        )}
        <div className={styles.calendarCardFooter}>
          <span className="subtle">{t('calendar.tzNote', { tz })}</span>
          <BrandStamp />
        </div>
      </div>
    </div>
  );
}

/** One grid row: the week's 7 day cells followed by its week-total box. */
function WeekRow({
  dates,
  month,
  today,
  sampleDate,
  isFirstWeek,
  cellByDate,
  currency,
  onOpenDay,
}: {
  dates: string[];
  month: string;
  today: string;
  sampleDate: string | undefined;
  isFirstWeek: boolean;
  cellByDate: Map<string, CalendarDayCellDto>;
  currency: string | undefined;
  onOpenDay: (date: string) => void;
}): JSX.Element {
  const { t } = useTranslation();
  return (
    <>
      {dates.map((date) => {
        const cell = cellByDate.get(date);
        const inMonth = date.slice(0, 7) === month;
        const isToday = date === today;
        const pnlClass = cell ? (cell.netPnl > 0 ? 'pos' : cell.netPnl < 0 ? 'neg' : '') : '';
        // Every in-month day opens its day view — so emotions can be journalled
        // before any trades exist (e.g. pre-market/mid-day, importing at EOD).
        // Adjacent-month days stay clickable only when they actually have trades.
        const clickable = inMonth || !!cell;
        return (
          <div
            key={date}
            data-tour={date === sampleDate ? 'calendar-day-sample' : undefined}
            className={cx(
              styles.calendarCell,
              !inMonth && styles.mutedCell,
              isToday && styles.today,
              pnlClass && styles[pnlClass],
              clickable && styles.clickable,
            )}
            onClick={clickable ? () => onOpenDay(date) : undefined}
          >
            <div className={styles.calendarDaynum}>{Number(date.slice(8, 10))}</div>
            {cell && (cell.tradeCount > 0 || cell.openTradeCount > 0) && (
              <div className={styles.calendarCellBody}>
                {cell.tradeCount > 0 && (
                  <>
                    <CockpitPnl
                      value={cell.netPnl}
                      currency={currency}
                      r={cell.netR ?? null}
                      rEstimated={(cell.estimatedTrades ?? 0) > 0}
                      rTitle={rTotalTitle(t, cell.estimatedTrades ?? 0)}
                    />
                    <div className="subtle">{t('calendar.cell.trades', { count: cell.tradeCount })}</div>
                  </>
                )}
                {cell.openTradeCount > 0 && (
                  <div className={styles.calendarOpen}>● {t('calendar.cell.open', { count: cell.openTradeCount })}</div>
                )}
              </div>
            )}
          </div>
        );
      })}
      <WeekTotalCell dates={dates} cellByDate={cellByDate} currency={currency} isFirstWeek={isFirstWeek} />
    </>
  );
}

/**
 * The trailing week-total box: net P/L, trade count, and profit factor summed over
 * the row's 7 days — including dimmed adjacent-month days, so the total always
 * matches what the row shows. Empty (just the label) on a tradeless week. Profit
 * factor follows the shared convention: null (shown "—") when the week has no losses.
 */
function WeekTotalCell({
  dates,
  cellByDate,
  currency,
  isFirstWeek,
}: {
  dates: string[];
  cellByDate: Map<string, CalendarDayCellDto>;
  currency: string | undefined;
  isFirstWeek: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const cells = dates.map((d) => cellByDate.get(d)).filter((c): c is CalendarDayCellDto => !!c);
  const netPnl = Math.round(cells.reduce((s, c) => s + c.netPnl, 0) * 100) / 100;
  const tradeCount = cells.reduce((s, c) => s + c.tradeCount, 0);
  // `?? 0` guards a stale/mid-deploy month payload without the sum fields.
  const profitSum = cells.reduce((s, c) => s + (c.profitSum ?? 0), 0);
  const lossSum = cells.reduce((s, c) => s + (c.lossSum ?? 0), 0);
  const profitFactor = lossSum > 0 ? profitSum / lossSum : null;
  // R total across the row, null unless some trade in it carried attributed risk —
  // that's what stands in for the dollar total while "Hide P/L" is on.
  const ratedTrades = cells.reduce((s, c) => s + (c.ratedTrades ?? 0), 0);
  const netR = ratedTrades > 0 ? Math.round(cells.reduce((s, c) => s + (c.netR ?? 0), 0) * 100) / 100 : null;
  const estimatedTrades = cells.reduce((s, c) => s + (c.estimatedTrades ?? 0), 0);
  const pnlClass = tradeCount > 0 ? (netPnl > 0 ? 'pos' : netPnl < 0 ? 'neg' : '') : '';

  return (
    <div
      data-tour={isFirstWeek ? 'calendar-week-rollup' : undefined}
      className={cx(styles.calendarCell, styles.calendarWeekCell, pnlClass && styles[pnlClass])}
    >
      <div className={styles.calendarWeekLabel}>{t('calendar.week.header')}</div>
      {tradeCount > 0 && (
        <div className={styles.calendarCellBody}>
          <CockpitPnl
            value={netPnl}
            currency={currency}
            r={netR}
            rEstimated={estimatedTrades > 0}
            rTitle={rTotalTitle(t, estimatedTrades)}
          />
          <div className="subtle">{t('calendar.cell.trades', { count: tradeCount })}</div>
          <div className={styles.calendarWeekRecord}>
            {t('calendar.week.profitFactor', { value: profitFactor != null ? f.number(profitFactor, 2) : '—' })}
          </div>
        </div>
      )}
    </div>
  );
}
