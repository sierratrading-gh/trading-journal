import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { TranslatableMessage } from '@trading-journal/shared';

/** Placeholder shown in place of an account name while account-hiding is on. */
export const ACCOUNT_MASK = '****';
/** Placeholder shown in place of a dollar figure while P/L-hiding is on (Cockpit). */
export const PNL_MASK = '•••';

const STORAGE_KEY = 'tj.privacy.hideAccounts';
const PNL_STORAGE_KEY = 'tj.privacy.hidePnl';
const EXEC_LABELS_STORAGE_KEY = 'tj.privacy.hideExecutionLabels';

/**
 * Client-only "privacy mode" — view preferences for screen-sharing / screenshots,
 * not account data. It lives device-local in localStorage (unlike app settings,
 * which round-trip to the API) because hiding is a per-screen choice, often
 * toggled on the spot before sharing, and never needs to follow the user across
 * devices. The first option is "hide accounts"; the shape leaves room for more.
 */
interface PrivacyContextValue {
  hideAccounts: boolean;
  setHideAccounts: (value: boolean) => void;
  /**
   * "Hide P/L" — masks P/L, MFE/MAE, commissions, and every other figure that reveals
   * trade size across the journal (trades, calendar, reports, weekly review, leak
   * register, ...). On the Cockpit specifically, dollar figures fall back to
   * R-multiples instead of a flat mask, so the live board stays useful while hiding
   * account balances.
   */
  hidePnl: boolean;
  setHidePnl: (value: boolean) => void;
  /**
   * Hide the "qty@price" label drawn above/below every execution marker on the
   * charts, for a cleaner read of the price action. The markers themselves stay.
   */
  hideExecutionLabels: boolean;
  setHideExecutionLabels: (value: boolean) => void;
  /** Returns the mask when account-hiding is on, otherwise the value verbatim. */
  maskAccount: (value: string | null | undefined) => string;
  /**
   * Mask the `account` interpolation in a translatable message (e.g. a tilt alert)
   * when account-hiding is on, so rendered alert text never leaks the identifier.
   * Returns the message untouched when hiding is off or it carries no account.
   */
  maskMessage: (message: TranslatableMessage) => TranslatableMessage;
}

const PrivacyContext = createContext<PrivacyContextValue | null>(null);

function initialFlag(key: string): boolean {
  return localStorage.getItem(key) === '1';
}

export function PrivacyProvider({ children }: { children: ReactNode }): JSX.Element {
  const [hideAccounts, setHideAccounts] = useState<boolean>(() => initialFlag(STORAGE_KEY));
  const [hidePnl, setHidePnl] = useState<boolean>(() => initialFlag(PNL_STORAGE_KEY));
  const [hideExecutionLabels, setHideExecutionLabels] = useState<boolean>(() =>
    initialFlag(EXEC_LABELS_STORAGE_KEY),
  );

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, hideAccounts ? '1' : '0');
  }, [hideAccounts]);
  useEffect(() => {
    localStorage.setItem(PNL_STORAGE_KEY, hidePnl ? '1' : '0');
  }, [hidePnl]);
  useEffect(() => {
    localStorage.setItem(EXEC_LABELS_STORAGE_KEY, hideExecutionLabels ? '1' : '0');
  }, [hideExecutionLabels]);

  const value = useMemo<PrivacyContextValue>(
    () => ({
      hideAccounts,
      setHideAccounts,
      hidePnl,
      setHidePnl,
      hideExecutionLabels,
      setHideExecutionLabels,
      maskAccount: (v) => (hideAccounts ? ACCOUNT_MASK : (v ?? '')),
      maskMessage: (m) =>
        hideAccounts && typeof m.data.account === 'string'
          ? { ...m, data: { ...m.data, account: ACCOUNT_MASK } }
          : m,
    }),
    [hideAccounts, hidePnl, hideExecutionLabels],
  );

  return <PrivacyContext.Provider value={value}>{children}</PrivacyContext.Provider>;
}

export function usePrivacy(): PrivacyContextValue {
  const ctx = useContext(PrivacyContext);
  if (!ctx) throw new Error('usePrivacy must be used within PrivacyProvider');
  return ctx;
}
