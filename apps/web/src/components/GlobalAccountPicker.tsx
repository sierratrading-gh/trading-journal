import { useTranslation } from 'react-i18next';
import { useAccounts } from '../hooks/queries';
import { useAccountScope } from '../state/AccountScopeContext';
import { AccountMultiSelect } from './AccountMultiSelect';

/**
 * Global account selector rendered in the top bar next to PrivacyMenu.
 * Scopes Cockpit, Trades, Calendar, Reports, and detail pages opened from them;
 * shown dimmed and inert on pages that always display all accounts.
 */
export function GlobalAccountPicker(): JSX.Element {
  const { t } = useTranslation();
  const accounts = useAccounts();
  const { scope, isScopedRoute, setFromPicker } = useAccountScope();

  const allIds = (accounts.data ?? []).map((a) => a.id);
  const selected = scope === null ? allIds : scope;

  return (
    <AccountMultiSelect
      accounts={accounts.data ?? []}
      selected={selected}
      onChange={setFromPicker}
      emptyLabel={t('calendar.filters.allAccounts')}
      disabled={!isScopedRoute}
      disabledTitle={t('nav.accountsAllOnly')}
    />
  );
}
