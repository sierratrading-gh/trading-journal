import { ACCOUNTS_NONE } from '../pages/tradesQuery';

/**
 * Global account filter selection:
 * - `null`  ⇒ All accounts (default; omitted from URL)
 * - `[]`    ⇒ Explicit "none" (`?accounts=none`)
 * - `[...]` ⇒ Specific subset of account IDs (sorted, deduplicated)
 */
export type AccountScope = null | string[];

/** Routes that respect the global account selector. */
export function isAccountScopedPath(pathname: string): boolean {
  return (
    pathname === '/cockpit' ||
    pathname === '/trades' ||
    pathname.startsWith('/trades/') ||
    pathname === '/calendar' ||
    pathname.startsWith('/calendar/') ||
    pathname === '/reports'
  );
}

/** Normalize a list of account IDs into a sorted, deduplicated array. */
export function normalizeAccountIds(ids: readonly string[]): string[] {
  return [...new Set(ids.map((s) => s.trim()).filter(Boolean))].sort();
}

/** Canonical comparison of two {@link AccountScope} values. */
export function scopesEqual(a: AccountScope, b: AccountScope): boolean {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Parse `?accounts=` (or legacy `?account=<id>`) from a URL search string.
 * Returns both the parsed scope and whether a legacy `account=` param was present.
 */
export function parseAccountsFromSearch(search: string): {
  scope: AccountScope;
  hasLegacyAccount: boolean;
} {
  const params = new URLSearchParams(search);
  const hasLegacyAccount = params.has('account');
  const raw = params.get('accounts');

  if (raw !== null) {
    if (raw === ACCOUNTS_NONE) return { scope: [], hasLegacyAccount };
    const ids = normalizeAccountIds(raw.split(','));
    return { scope: ids.length > 0 ? ids : null, hasLegacyAccount };
  }

  const legacy = params.get('account')?.trim();
  if (legacy) {
    return { scope: [legacy], hasLegacyAccount: true };
  }

  return { scope: null, hasLegacyAccount };
}

/**
 * Produce a new `URLSearchParams` with `scope` serialized into `?accounts=`
 * (and any legacy `?account=` removed).
 */
export function applyAccountScopeToSearch(search: string, scope: AccountScope): URLSearchParams {
  const params = new URLSearchParams(search);
  params.delete('account');
  if (scope === null) {
    params.delete('accounts');
  } else if (scope.length === 0) {
    params.set('accounts', ACCOUNTS_NONE);
  } else {
    params.set('accounts', normalizeAccountIds(scope).join(','));
  }
  return params;
}

/** Build a `?accounts=...` search string (or `""` for All accounts) for nav links. */
export function accountScopeSearch(scope: AccountScope): string {
  const params = applyAccountScopeToSearch('', scope);
  const str = params.toString();
  return str ? `?${str}` : '';
}

/**
 * Convert a raw picker selection (`ids` from `AccountMultiSelect`) into an
 * {@link AccountScope}: selecting every known account collapses to `null` ("All").
 */
export function pickerIdsToScope(ids: readonly string[], allAccountIds: readonly string[]): AccountScope {
  const normalized = normalizeAccountIds(ids);
  if (allAccountIds.length > 0 && normalized.length >= allAccountIds.length) {
    return null;
  }
  return normalized;
}

/**
 * Drop any selected account IDs that no longer exist. If a non-empty subset
 * becomes empty because every selected account was deleted, fall back to `null`
 * ("All accounts") rather than stranding the user on an empty "None" view.
 */
export function pruneDeletedAccounts(scope: AccountScope, validIds: readonly string[]): AccountScope {
  if (scope === null || scope.length === 0) return scope;
  const validSet = new Set(validIds);
  const remaining = scope.filter((id) => validSet.has(id));
  return remaining.length === 0 ? null : remaining;
}

export type SyncDecision =
  | { action: 'noop' }
  | { action: 'clear-pending' }
  | { action: 'adopt-url'; nextScope: AccountScope; rewriteUrl: boolean };

/**
 * Pure URL ↔ context sync decision.
 *
 * React Router v7 applies `navigate()` inside `startTransition`, so a picker
 * update renders before `location.search` updates. Holding `pendingPick` until
 * the URL catches up prevents a naive sync effect from reverting the pick.
 */
export function decideAccountScopeSync(input: {
  pathname: string;
  search: string;
  scope: AccountScope;
  pendingPick: AccountScope | undefined;
}): SyncDecision {
  const { pathname, search, scope, pendingPick } = input;
  if (!isAccountScopedPath(pathname)) {
    return { action: 'noop' };
  }

  const { scope: urlScope, hasLegacyAccount } = parseAccountsFromSearch(search);

  if (pendingPick !== undefined) {
    if (scopesEqual(urlScope, pendingPick) && !hasLegacyAccount) {
      return { action: 'clear-pending' };
    }
    return { action: 'noop' };
  }

  if (hasLegacyAccount) {
    return { action: 'adopt-url', nextScope: urlScope, rewriteUrl: true };
  }

  if (!scopesEqual(urlScope, scope)) {
    return { action: 'adopt-url', nextScope: urlScope, rewriteUrl: false };
  }

  return { action: 'noop' };
}
