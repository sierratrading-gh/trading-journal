import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { DecisionGroup, DecisionGroupMember } from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useFormat } from '../hooks/useFormat';
import { usePrivacy } from '../state/PrivacyContext';
import { useToast } from '../state/ToastContext';
import { Dash, DirectionBadge, MaskedPnl, OpenBadge, Pnl } from './values';
import { cx } from '../utils/cx';
import styles from './DecisionTradesTable.module.css';

const COLUMNS: Array<{ key: string; labelKey: string | null; num?: boolean }> = [
  { key: 'select', labelKey: null },
  { key: 'openedAt', labelKey: 'trades.col.openedAt' },
  { key: 'account', labelKey: 'trades.col.account' },
  { key: 'contract', labelKey: 'trades.col.contract' },
  { key: 'direction', labelKey: 'trades.col.direction' },
  { key: 'qty', labelKey: 'trades.col.qty', num: true },
  { key: 'avgEntry', labelKey: 'trades.col.avgEntry', num: true },
  { key: 'avgExit', labelKey: 'trades.col.avgExit', num: true },
  { key: 'pnl', labelKey: 'trades.col.pnl', num: true },
  { key: 'confidence', labelKey: 'trades.col.confidence', num: true },
  { key: 'points', labelKey: 'trades.col.points', num: true },
  { key: 'duration', labelKey: 'trades.col.duration', num: true },
  { key: 'deltaEntry', labelKey: 'trades.col.deltaEntry', num: true },
];

interface Props {
  groups: DecisionGroup[];
  onOpen: (tradeId: string) => void;
}

/**
 * The decision-grouped trades table: one row per decision (the logical trade a copy
 * fleet replicates), expandable into its per-account member rows with the entry-delta
 * divergence column. Solo/singleton decisions render as plain trade rows — no copying
 * is implied for them.
 *
 * Grouping corrections live here too: select whole rows (a fleet row = all its members)
 * and merge them into one manual decision, split a fleet the burst window wrongly
 * joined, or reset a manual override back to automatic clustering. Manual groupings
 * carry a ✎ marker — the user's word beats the heuristic until reset.
 */
export function DecisionTradesTable({ groups, onOpen }: Props): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  /** Selected GROUP keys (a fleet row selects all its members' trades). */
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  const toggleIn = (set: ReadonlySet<string>, key: string): Set<string> => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  };

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['trades'] });
    void queryClient.invalidateQueries({ queryKey: ['analyticsSummary'] });
    void queryClient.invalidateQueries({ queryKey: ['analyticsBreakdown'] });
  };
  const onError = (err: unknown) =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));

  const merge = useMutation({
    mutationFn: (tradeIds: string[]) => api.mergeDecisions(tradeIds),
    onSuccess: () => {
      setSelected(new Set());
      invalidate();
      push('success', t('trades.group.merged'));
    },
    onError,
  });
  const split = useMutation({
    mutationFn: (decisionId: string) => api.splitDecision(decisionId),
    onSuccess: () => {
      invalidate();
      push('success', t('trades.group.splitDone'));
    },
    onError,
  });
  const reset = useMutation({
    mutationFn: (decisionId: string) => api.resetDecision(decisionId),
    onSuccess: () => {
      invalidate();
      push('success', t('trades.group.resetDone'));
    },
    onError,
  });

  const selectedGroups = groups.filter((g) => selected.has(g.key));
  const selectedTradeIds = selectedGroups.flatMap((g) => g.members.map((m) => m.trade.id));
  // Client-side compatibility precheck (the server re-validates on canonical symbols):
  // one decision = one contract root + one direction.
  const compatible =
    selectedGroups.length >= 2 &&
    new Set(selectedGroups.map((g) => `${g.members[0]!.trade.symbolRoot}|${g.direction}`)).size === 1;

  return (
    <div>
      {selected.size > 0 && (
        <div className={styles.selectionBar}>
          <span>{t('trades.group.selected', { count: selectedGroups.length })}</span>
          <button
            className="btn btn-primary btn-sm"
            disabled={!compatible || merge.isPending}
            title={compatible ? undefined : t('trades.group.mergeHint')}
            onClick={() => merge.mutate(selectedTradeIds)}
          >
            {t('trades.group.merge')}
          </button>
          <button className="btn btn-sm" onClick={() => setSelected(new Set())}>
            {t('trades.group.clear')}
          </button>
        </div>
      )}
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              {COLUMNS.map((c) => (
                <th key={c.key} className={c.num ? 'num' : ''}>
                  {c.labelKey ? t(c.labelKey) : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => {
              const check = (
                <td className={styles.checkCell} onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    aria-label={t('trades.group.selectRow')}
                    checked={selected.has(g.key)}
                    onChange={() => setSelected(toggleIn(selected, g.key))}
                  />
                </td>
              );
              return g.isFleet ? (
                <FleetRows
                  key={g.key}
                  group={g}
                  checkCell={check}
                  expanded={expanded.has(g.key)}
                  onToggle={() => setExpanded(toggleIn(expanded, g.key))}
                  onOpen={onOpen}
                  onSplit={() => split.mutate(g.members[0]!.trade.decisionId!)}
                  onReset={() => reset.mutate(g.members[0]!.trade.decisionId!)}
                  busy={split.isPending || reset.isPending}
                />
              ) : (
                <MemberRow
                  key={g.key}
                  member={g.members[0]!}
                  checkCell={check}
                  onOpen={onOpen}
                  onResetManual={
                    g.isManual && g.members[0]!.trade.decisionId
                      ? () => reset.mutate(g.members[0]!.trade.decisionId!)
                      : undefined
                  }
                />
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function FleetRows({
  group: g,
  checkCell,
  expanded,
  onToggle,
  onOpen,
  onSplit,
  onReset,
  busy,
}: {
  group: DecisionGroup;
  checkCell: JSX.Element;
  expanded: boolean;
  onToggle: () => void;
  onOpen: (tradeId: string) => void;
  onSplit: () => void;
  onReset: () => void;
  busy: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  return (
    <>
      <tr className={cx('clickable', styles.fleetRow)} onClick={onToggle} aria-expanded={expanded}>
        {checkCell}
        <td>
          <span className={styles.chevron}>{expanded ? '▾' : '▸'}</span>
          {f.dateTime(g.anchorOpenedAtUtc)}
        </td>
        <td>
          <span className={styles.fleetBadge} title={t('trades.group.hint')}>
            {t('trades.group.accounts', { count: g.accountCount })}
            {g.isManual && (
              <span className={styles.manualMark} title={t('trades.group.manualHint')}>
                {' '}✎
              </span>
            )}
          </span>
        </td>
        <td>
          {g.contractSymbol}
          {g.status === 'open' && (
            <>
              {' '}
              <OpenBadge openQty={g.openQty} />
            </>
          )}
        </td>
        <td>
          <DirectionBadge direction={g.direction} />
        </td>
        <td className="num">{g.qtyTotal}</td>
        <td className="num" title={t('trades.group.medianTitle')}>
          {f.price(g.medianEntry)}
        </td>
        <td className="num" title={t('trades.group.medianTitle')}>
          {g.medianExit !== null ? f.price(g.medianExit) : <Dash />}
        </td>
        <td className="num">
          <Pnl value={g.pnl} currency={g.currency} />
          {!g.hasCommissionData && g.pnl !== null && (
            <span className="subtle"> {t('trades.grossTag')}</span>
          )}
        </td>
        <td className="num">{g.confidence ?? <Dash />}</td>
        <td className="num">
          {g.medianPnlPoints !== null ? <MaskedPnl>{f.signed(g.medianPnlPoints)}</MaskedPnl> : <Dash />}
        </td>
        <td className="num">{g.maxDurationSec !== null ? f.duration(g.maxDurationSec) : <Dash />}</td>
        <td className="num" title={t('trades.group.spreadTitle')}>
          {g.entrySpreadPoints !== null ? f.number(g.entrySpreadPoints) : <Dash />}
        </td>
      </tr>
      {expanded && (
        <>
          {g.members.map((m) => (
            <MemberRow key={m.trade.id} member={m} onOpen={onOpen} indent />
          ))}
          <tr className={styles.actionRow}>
            <td colSpan={COLUMNS.length}>
              <button className="btn btn-sm" disabled={busy} onClick={onSplit}>
                {t('trades.group.split')}
              </button>
              {g.isManual && (
                <button className="btn btn-sm" disabled={busy} onClick={onReset}>
                  {t('trades.group.reset')}
                </button>
              )}
            </td>
          </tr>
        </>
      )}
    </>
  );
}

function MemberRow({
  member: { trade, entryDeltaPoints },
  checkCell,
  onOpen,
  onResetManual,
  indent = false,
}: {
  member: DecisionGroupMember;
  checkCell?: JSX.Element;
  onOpen: (tradeId: string) => void;
  /** Present on a manually-split singleton: the ✎ marker doubles as "reset to auto". */
  onResetManual?: () => void;
  indent?: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { maskAccount } = usePrivacy();
  const pnl = trade.hasCommissionData ? trade.netPnl : trade.grossPnl;

  return (
    <tr className={cx('clickable', indent && styles.memberRow)} onClick={() => onOpen(trade.id)}>
      {checkCell ?? <td className={styles.checkCell} />}
      <td className={cx(indent && styles.memberIndent)}>
        {f.dateTime(trade.openedAtUtc)}
        {onResetManual && (
          <button
            className={styles.manualReset}
            title={`${t('trades.group.manualHint')} — ${t('trades.group.reset')}`}
            onClick={(e) => {
              e.stopPropagation();
              onResetManual();
            }}
          >
            ✎
          </button>
        )}
      </td>
      <td>{maskAccount(trade.accountIdentifier)}</td>
      <td>
        {trade.contractSymbol}
        {trade.status === 'open' && (
          <>
            {' '}
            <OpenBadge openQty={trade.openQty} />
          </>
        )}
        {!trade.hasMarketData && <span className="subtle"> · {t('trades.noChartHint')}</span>}
      </td>
      <td>
        <DirectionBadge direction={trade.direction} />
      </td>
      <td className="num">{trade.qtyTotal}</td>
      <td className="num">{f.price(trade.avgEntry)}</td>
      <td className="num">{trade.avgExit !== null ? f.price(trade.avgExit) : <Dash />}</td>
      <td className="num">
        <Pnl value={pnl} currency={trade.currency} />
        {!trade.hasCommissionData && pnl !== null && (
          <span className="subtle"> {t('trades.grossTag')}</span>
        )}
      </td>
      <td className="num">{trade.confidence ?? <Dash />}</td>
      <td className="num">{trade.pnlPoints !== null ? <MaskedPnl>{f.signed(trade.pnlPoints)}</MaskedPnl> : <Dash />}</td>
      <td className="num">{trade.durationSec !== null ? f.duration(trade.durationSec) : <Dash />}</td>
      <td className="num" title={t('trades.group.deltaTitle')}>
        <EntryDelta value={entryDeltaPoints} />
      </td>
    </tr>
  );
}

/** Signed entry delta vs the fleet median: positive = worse fill (coloured accordingly). */
function EntryDelta({ value }: { value: number | null }): JSX.Element {
  const f = useFormat();
  if (value === null) return <Dash />;
  if (value === 0) return <span className="muted">0</span>;
  return <span className={value > 0 ? 'pnl-negative' : 'pnl-positive'}>{f.signed(value)}</span>;
}
