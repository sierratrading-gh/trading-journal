import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { TradeListItemDto } from '@trading-journal/shared';
import { useFormat } from '../hooks/useFormat';
import { usePrivacy } from '../state/PrivacyContext';
import { useSettings } from '../state/SettingsContext';
import { Dash, DirectionBadge, MaskedPnl, OpenBadge, Pnl } from './values';
import type { SortKey } from '../pages/tradesQuery';

const COLUMNS: Array<{ key: string; labelKey: string; sort?: SortKey; num?: boolean }> = [
  { key: 'openedAt', labelKey: 'trades.col.openedAt', sort: 'openedAtUtc' },
  { key: 'account', labelKey: 'trades.col.account' },
  { key: 'contract', labelKey: 'trades.col.contract', sort: 'contractSymbol' },
  { key: 'setup', labelKey: 'trades.col.setup' },
  { key: 'direction', labelKey: 'trades.col.direction' },
  { key: 'qty', labelKey: 'trades.col.qty', sort: 'qtyTotal', num: true },
  { key: 'avgEntry', labelKey: 'trades.col.avgEntry', sort: 'avgEntry', num: true },
  { key: 'avgExit', labelKey: 'trades.col.avgExit', sort: 'avgExit', num: true },
  { key: 'pnl', labelKey: 'trades.col.pnl', sort: 'netPnl', num: true },
  { key: 'r', labelKey: 'trades.col.r', sort: 'rMultiple', num: true },
  { key: 'confidence', labelKey: 'trades.col.confidence', sort: 'confidence', num: true },
  { key: 'points', labelKey: 'trades.col.points', sort: 'pnlPoints', num: true },
  { key: 'duration', labelKey: 'trades.col.duration', sort: 'durationSec', num: true },
  { key: 'mfeMae', labelKey: 'trades.col.mfeMae', sort: 'mfePoints', num: true },
  { key: 'postMfe', labelKey: 'trades.col.postMfe', sort: 'postExitMfePoints', num: true },
];

interface Props {
  trades: TradeListItemDto[];
  sortBy: SortKey;
  sortDir: 'asc' | 'desc';
  onToggleSort: (key?: SortKey) => void;
  onOpen: (id: string) => void;
  selectedIds?: ReadonlySet<string>;
  focusedId?: string | null;
  onToggleSelect?: (id: string, shiftKey: boolean) => void;
  onToggleAll?: (checked: boolean) => void;
}

/** The sortable trades table — shared by the Trades page and the Calendar day view. */
export function TradesTable({
  trades,
  sortBy,
  sortDir,
  onToggleSort,
  onOpen,
  selectedIds,
  focusedId,
  onToggleSelect,
  onToggleAll,
}: Props): JSX.Element {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const requireSetup = settings.cockpit.requireStrategyTag;
  const selectable = Boolean(selectedIds && onToggleSelect && onToggleAll);
  const allSelected =
    selectable && trades.length > 0 && trades.every((tr) => selectedIds!.has(tr.id));

  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
            {selectable && (
              <th style={{ width: '32px' }}>
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={(e) => onToggleAll!(e.target.checked)}
                  aria-label={t('trades.bulk.selectAll')}
                />
              </th>
            )}
            {COLUMNS.map((c) => (
              <th
                key={c.key}
                className={`${c.num ? 'num' : ''} ${c.sort ? 'sortable' : ''}`.trim()}
                onClick={() => onToggleSort(c.sort)}
              >
                {t(c.labelKey)}
                {c.sort === sortBy ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {trades.map((trade) => (
            <TradeRow
              key={trade.id}
              trade={trade}
              requireSetup={requireSetup}
              selectable={selectable}
              selected={selectedIds?.has(trade.id) ?? false}
              focused={focusedId === trade.id}
              onToggleSelect={onToggleSelect}
              onOpen={() => onOpen(trade.id)}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TradeRow({
  trade,
  requireSetup,
  selectable,
  selected,
  focused,
  onToggleSelect,
  onOpen,
}: {
  trade: TradeListItemDto;
  requireSetup: boolean;
  selectable: boolean;
  selected: boolean;
  focused: boolean;
  onToggleSelect?: (id: string, shiftKey: boolean) => void;
  onOpen: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { maskAccount } = usePrivacy();
  const rowRef = useRef<HTMLTableRowElement>(null);
  const pnl = trade.hasCommissionData ? trade.netPnl : trade.grossPnl;
  const strategyTags = (trade.tags ?? []).filter((tg) => tg.type === 'strategy');
  const missingSetup = requireSetup && trade.status === 'closed' && strategyTags.length === 0;

  useEffect(() => {
    if (focused) {
      rowRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [focused]);

  const rowStyle: React.CSSProperties | undefined = focused
    ? {
        background: 'color-mix(in srgb, var(--color-primary) 12%, transparent)',
        boxShadow: 'inset 3px 0 0 var(--color-primary)',
      }
    : selected
      ? { background: 'color-mix(in srgb, var(--color-primary) 6%, transparent)' }
      : missingSetup
        ? { background: 'color-mix(in srgb, var(--color-warning, #d97706) 8%, transparent)' }
        : undefined;

  return (
    <tr ref={rowRef} className="clickable" style={rowStyle} onClick={onOpen}>
      {selectable && (
        <td
          onClick={(e) => {
            e.stopPropagation();
          }}
        >
          <input
            type="checkbox"
            checked={selected}
            onChange={(e) => onToggleSelect!(trade.id, (e.nativeEvent as MouseEvent).shiftKey)}
            aria-label={trade.contractSymbol}
          />
        </td>
      )}
      <td>{f.dateTime(trade.openedAtUtc)}</td>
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
        {strategyTags.length > 0 ? (
          <span style={{ display: 'inline-flex', gap: '4px', flexWrap: 'wrap' }}>
            {strategyTags.map((tg) => (
              <span
                key={tg.id}
                className="badge"
                style={tg.color ? { borderColor: tg.color } : undefined}
              >
                {tg.name}
              </span>
            ))}
          </span>
        ) : missingSetup ? (
          <span className="badge badge-warning">{t('mandatorySetup.missingBadge')}</span>
        ) : (
          <Dash />
        )}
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
      <td className="num">
        {trade.rMultiple !== null ? (
          <span
            className={trade.rMultiple > 0 ? 'pnl-positive' : trade.rMultiple < 0 ? 'pnl-negative' : undefined}
            title={t(`risk.source.${trade.riskSource ?? 'inferred'}`)}
          >
            {f.signed(trade.rMultiple)}R{trade.riskSource === 'inferred' && <span className="subtle">~</span>}
            {trade.riskSource === 'manual' && <span className="subtle">✎</span>}
            {/* Modelled denominator, not a stop that existed — marked so it never reads as measured. */}
            {trade.riskSource === 'estimated' && <span className="subtle">≈</span>}
          </span>
        ) : (
          // No attributable stop — a normal style outcome, shown as quietly absent.
          <Dash />
        )}
      </td>
      <td className="num" title={trade.confidence !== null ? t('confidence.value', { n: trade.confidence }) : t('confidence.unset')}>
        {trade.confidence ?? <Dash />}
      </td>
      <td className="num">{trade.pnlPoints !== null ? <MaskedPnl>{f.signed(trade.pnlPoints)}</MaskedPnl> : <Dash />}</td>
      <td className="num">{trade.durationSec !== null ? f.duration(trade.durationSec) : <Dash />}</td>
      <td className="num">
        {trade.mfePoints !== null && trade.maePoints !== null ? (
          <MaskedPnl>
            <span className="pnl-positive">{f.number(trade.mfePoints)}</span>
            {' / '}
            <span className="pnl-negative">{f.number(trade.maePoints)}</span>
          </MaskedPnl>
        ) : (
          <Dash />
        )}
      </td>
      <td className="num">
        {trade.postExitMfePoints != null ? (
          <MaskedPnl>
            <span className="pnl-positive">{f.number(trade.postExitMfePoints)}</span>
            {trade.postExitStoppedOut && (
              <span className="subtle" title={t('postExit.stoppedOutHint')}> · ✕</span>
            )}
          </MaskedPnl>
        ) : (
          <Dash />
        )}
      </td>
    </tr>
  );
}
