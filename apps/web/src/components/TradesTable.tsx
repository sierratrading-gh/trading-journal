import { useTranslation } from 'react-i18next';
import type { TradeListItemDto } from '@trading-journal/shared';
import { useFormat } from '../hooks/useFormat';
import { usePrivacy } from '../state/PrivacyContext';
import { Dash, DirectionBadge, MaskedPnl, OpenBadge, Pnl } from './values';
import type { SortKey } from '../pages/tradesQuery';

const COLUMNS: Array<{ key: string; labelKey: string; sort?: SortKey; num?: boolean }> = [
  { key: 'openedAt', labelKey: 'trades.col.openedAt', sort: 'openedAtUtc' },
  { key: 'account', labelKey: 'trades.col.account' },
  { key: 'contract', labelKey: 'trades.col.contract', sort: 'contractSymbol' },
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
];

interface Props {
  trades: TradeListItemDto[];
  sortBy: SortKey;
  sortDir: 'asc' | 'desc';
  onToggleSort: (key?: SortKey) => void;
  onOpen: (id: string) => void;
}

/** The sortable trades table — shared by the Trades page and the Calendar day view. */
export function TradesTable({ trades, sortBy, sortDir, onToggleSort, onOpen }: Props): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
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
            <TradeRow key={trade.id} trade={trade} onOpen={() => onOpen(trade.id)} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TradeRow({ trade, onOpen }: { trade: TradeListItemDto; onOpen: () => void }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { maskAccount } = usePrivacy();
  const pnl = trade.hasCommissionData ? trade.netPnl : trade.grossPnl;

  return (
    <tr className="clickable" onClick={onOpen}>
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
    </tr>
  );
}
