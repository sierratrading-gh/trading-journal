import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AccountDayStateDto } from '@trading-journal/shared';
import { useFormat } from '../hooks/useFormat';
import { PNL_MASK, usePrivacy } from '../state/PrivacyContext';
import { cx } from '../utils/cx';
import { InfoTip } from './InfoTip';
import { MaskedPnl, Pnl } from './values';
import styles from './AccountDayCard.module.css';

/**
 * One account's day, as a mini-card: realized P/L, the peak that P/L reached with the
 * open position counted, and the room left before the daily stop.
 *
 * Shared by the Cockpit's live account rail and the Calendar day view so a session reads
 * the same during it and after it; `badges` carries whatever pills the surface adds (the
 * Cockpit's open-position / locked-out / muted state).
 */
export function AccountDayCard({
  account,
  currency,
  badges,
}: {
  account: AccountDayStateDto;
  currency: string;
  badges?: ReactNode;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { maskAccount, hidePnl } = usePrivacy();
  // Remaining buffer before the stop locks the account out (when a stop is set).
  const buffer =
    account.dailyMaxLossUsd != null && account.dailyMaxLossUsd > 0
      ? account.dailyMaxLossUsd + account.realizedPnl // realized is negative when losing
      : null;
  const pct = buffer != null && account.dailyMaxLossUsd ? Math.max(0, Math.min(1, buffer / account.dailyMaxLossUsd)) : null;
  // Excursion needs market data; without it for every trade the peak is a floor, so the
  // card shows its coverage rather than passing a partial number off as the day's high.
  const partialPeak = account.excursionTrades < account.closedTrades;

  return (
    <div className={cx(styles.acct, account.lockedOut && styles.acctLocked)}>
      <div className={styles.acctTop}>
        <span className={styles.acctId}>{maskAccount(account.identifier)}</span>
        <span className="spacer" />
        <Pnl value={account.realizedPnl} currency={currency} />
      </div>
      {badges && <div className={styles.acctMeta}>{badges}</div>}
      <div className={styles.peak}>
        <span className={styles.peakLabel}>
          {t('cockpit.account.maxOpenPnl')}
          <InfoTip k="info.cockpit.maxOpenPnl" label={t('cockpit.account.maxOpenPnl')} />
        </span>
        {partialPeak && (
          <span className="subtle">
            {t('cockpit.account.coverage', { n: account.excursionTrades, total: account.closedTrades })}
          </span>
        )}
        <span className={styles.peakValue}>
          <MaskedPnl>
            <span className={account.maxOpenPnl > 0 ? 'pnl-positive' : undefined}>
              {f.currency(account.maxOpenPnl, currency)}
            </span>
          </MaskedPnl>
        </span>
      </div>
      {pct != null && !account.lockedOut && (
        <div className={styles.buffer}>
          <div className={styles.bufferTrack}>
            <div
              className={cx(styles.bufferFill, pct <= 0.25 && styles.bufferFillLow)}
              style={{ width: `${pct * 100}%` }}
            />
          </div>
          <span className={styles.bufferLabel}>
            {t('cockpit.account.buffer', { amount: hidePnl ? PNL_MASK : f.currency(buffer ?? 0, currency) })}
          </span>
        </div>
      )}
    </div>
  );
}

/** The account cards laid out for a surface wider than a rail (the Calendar day view). */
export function AccountDayGrid({
  accounts,
  currency,
}: {
  accounts: readonly AccountDayStateDto[];
  currency: string;
}): JSX.Element {
  return (
    <div className={styles.grid}>
      {accounts.map((a) => (
        <AccountDayCard key={a.accountId} account={a} currency={currency} />
      ))}
    </div>
  );
}
