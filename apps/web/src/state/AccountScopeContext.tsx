import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAccounts } from '../hooks/queries';
import {
  accountScopeSearch,
  applyAccountScopeToSearch,
  decideAccountScopeSync,
  isAccountScopedPath,
  parseAccountsFromSearch,
  pickerIdsToScope,
  pruneDeletedAccounts,
  scopesEqual,
  type AccountScope,
} from './accountScope';

interface AccountScopeContextValue {
  /** Current selection (`null` = All accounts, `[]` = None, `[...]` = subset). */
  scope: AccountScope;
  /** Whether the current route filters by account. */
  isScopedRoute: boolean;
  /** Update selection from the top-bar picker (mirrors into `?accounts=` on scoped routes). */
  setFromPicker: (ids: string[]) => void;
  /** Build a `to` target for nav links so scoped tabs carry the active selection. */
  scopedTo: (pathname: string) => string;
}

const AccountScopeContext = createContext<AccountScopeContextValue | null>(null);

export function AccountScopeProvider({ children }: { children: ReactNode }): JSX.Element {
  const location = useLocation();
  const navigate = useNavigate();
  const accounts = useAccounts();

  const [scope, setScope] = useState<AccountScope>(() => {
    if (!isAccountScopedPath(location.pathname)) return null;
    return parseAccountsFromSearch(location.search).scope;
  });

  // Holds the latest picker choice until React Router's startTransition commits
  // the matching URL, preventing stale-URL effects from reverting the pick.
  const pendingPickRef = useRef<AccountScope | undefined>(undefined);

  const isScopedRoute = isAccountScopedPath(location.pathname);

  // Sync URL → context (initial deep links, back/forward, legacy `account=` rewrites).
  useEffect(() => {
    const decision = decideAccountScopeSync({
      pathname: location.pathname,
      search: location.search,
      scope,
      pendingPick: pendingPickRef.current,
    });

    if (decision.action === 'clear-pending') {
      pendingPickRef.current = undefined;
      return;
    }

    if (decision.action === 'adopt-url') {
      setScope(decision.nextScope);
      if (decision.rewriteUrl) {
        const next = applyAccountScopeToSearch(location.search, decision.nextScope);
        const searchStr = next.toString();
        navigate({ pathname: location.pathname, search: searchStr ? `?${searchStr}` : '' }, { replace: true });
      }
    }
  }, [location.pathname, location.search, scope, navigate]);

  // Drop deleted accounts from the active selection; if none remain, reset to All.
  useEffect(() => {
    if (!accounts.data) return;
    const validIds = accounts.data.map((a) => a.id);
    const pruned = pruneDeletedAccounts(scope, validIds);
    if (scopesEqual(pruned, scope)) return;

    setScope(pruned);
    if (isAccountScopedPath(location.pathname)) {
      pendingPickRef.current = pruned;
      const next = applyAccountScopeToSearch(location.search, pruned);
      const searchStr = next.toString();
      navigate({ pathname: location.pathname, search: searchStr ? `?${searchStr}` : '' }, { replace: true });
    }
  }, [accounts.data, scope, location.pathname, location.search, navigate]);

  const setFromPicker = useCallback(
    (ids: string[]) => {
      const allIds = (accounts.data ?? []).map((a) => a.id);
      const nextScope = pickerIdsToScope(ids, allIds);
      setScope(nextScope);
      if (isAccountScopedPath(location.pathname)) {
        pendingPickRef.current = nextScope;
        const next = applyAccountScopeToSearch(location.search, nextScope);
        // Changing accounts on Trades invalidates the current page number.
        if (location.pathname === '/trades') next.delete('page');
        const searchStr = next.toString();
        navigate({ pathname: location.pathname, search: searchStr ? `?${searchStr}` : '' }, { replace: true });
      }
    },
    [accounts.data, location.pathname, location.search, navigate],
  );

  const scopedTo = useCallback(
    (pathname: string): string => {
      if (!isAccountScopedPath(pathname)) return pathname;
      return `${pathname}${accountScopeSearch(scope)}`;
    },
    [scope],
  );

  const value = useMemo<AccountScopeContextValue>(
    () => ({ scope, isScopedRoute, setFromPicker, scopedTo }),
    [scope, isScopedRoute, setFromPicker, scopedTo],
  );

  return <AccountScopeContext.Provider value={value}>{children}</AccountScopeContext.Provider>;
}

export function useAccountScope(): AccountScopeContextValue {
  const ctx = useContext(AccountScopeContext);
  if (!ctx) throw new Error('useAccountScope must be used within AccountScopeProvider');
  return ctx;
}
