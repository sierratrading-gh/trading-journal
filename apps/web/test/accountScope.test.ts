import { describe, expect, it } from 'vitest';
import {
  accountScopeSearch,
  applyAccountScopeToSearch,
  decideAccountScopeSync,
  isAccountScopedPath,
  parseAccountsFromSearch,
  pickerIdsToScope,
  pruneDeletedAccounts,
  scopesEqual,
} from '../src/state/accountScope';

describe('isAccountScopedPath', () => {
  it('returns true for Cockpit, Trades, Calendar, Reports, and their detail pages', () => {
    expect(isAccountScopedPath('/cockpit')).toBe(true);
    expect(isAccountScopedPath('/trades')).toBe(true);
    expect(isAccountScopedPath('/trades/tr-123')).toBe(true);
    expect(isAccountScopedPath('/calendar')).toBe(true);
    expect(isAccountScopedPath('/calendar/2026-12-19')).toBe(true);
    expect(isAccountScopedPath('/reports')).toBe(true);
  });

  it('returns false for Review, Assistant, and Settings', () => {
    expect(isAccountScopedPath('/review')).toBe(false);
    expect(isAccountScopedPath('/review/weekly')).toBe(false);
    expect(isAccountScopedPath('/assistant')).toBe(false);
    expect(isAccountScopedPath('/settings/accounts')).toBe(false);
  });
});

describe('parseAccountsFromSearch & applyAccountScopeToSearch', () => {
  it('parses absent param as null (All accounts)', () => {
    expect(parseAccountsFromSearch('')).toEqual({ scope: null, hasLegacyAccount: false });
    expect(parseAccountsFromSearch('?symbol=ES')).toEqual({ scope: null, hasLegacyAccount: false });
  });

  it('parses accounts=none as explicit empty selection', () => {
    expect(parseAccountsFromSearch('?accounts=none')).toEqual({ scope: [], hasLegacyAccount: false });
  });

  it('parses comma-separated accounts sorted and deduplicated', () => {
    expect(parseAccountsFromSearch('?accounts=b,a,b')).toEqual({
      scope: ['a', 'b'],
      hasLegacyAccount: false,
    });
  });

  it('parses legacy account=<id> and flags hasLegacyAccount', () => {
    expect(parseAccountsFromSearch('?account=acct-1')).toEqual({
      scope: ['acct-1'],
      hasLegacyAccount: true,
    });
  });

  it('serializes scope into search params while preserving other params and stripping legacy account', () => {
    expect(applyAccountScopeToSearch('?symbol=NQ&account=old', ['b', 'a']).toString()).toBe('symbol=NQ&accounts=a%2Cb');
    expect(applyAccountScopeToSearch('?symbol=NQ&accounts=a', null).toString()).toBe('symbol=NQ');
    expect(applyAccountScopeToSearch('?symbol=NQ', []).toString()).toBe('symbol=NQ&accounts=none');
    expect(accountScopeSearch(null)).toBe('');
    expect(accountScopeSearch([])).toBe('?accounts=none');
    expect(accountScopeSearch(['a'])).toBe('?accounts=a');
  });
});

describe('pickerIdsToScope & pruneDeletedAccounts', () => {
  it('collapses selecting all accounts to null', () => {
    expect(pickerIdsToScope(['a', 'b'], ['a', 'b'])).toBeNull();
    expect(pickerIdsToScope(['b'], ['a', 'b'])).toEqual(['b']);
    expect(pickerIdsToScope([], ['a', 'b'])).toEqual([]);
  });

  it('drops deleted accounts and resets to All if none remain', () => {
    expect(pruneDeletedAccounts(['a', 'b'], ['a', 'c'])).toEqual(['a']);
    expect(pruneDeletedAccounts(['b'], ['a', 'c'])).toBeNull();
    expect(pruneDeletedAccounts(null, ['a'])).toBeNull();
    expect(pruneDeletedAccounts([], ['a'])).toEqual([]);
  });

  it('compares scopes accurately', () => {
    expect(scopesEqual(null, null)).toBe(true);
    expect(scopesEqual(null, [])).toBe(false);
    expect(scopesEqual(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(scopesEqual(['a'], ['b'])).toBe(false);
  });
});

describe('decideAccountScopeSync', () => {
  it('noops on unscoped routes', () => {
    expect(
      decideAccountScopeSync({
        pathname: '/settings/accounts',
        search: '',
        scope: ['a'],
        pendingPick: undefined,
      }),
    ).toEqual({ action: 'noop' });
  });

  it('holds pendingPick until URL catches up (react-router v7 startTransition)', () => {
    // Picker just selected All (null), but URL still has stale ?accounts=a
    expect(
      decideAccountScopeSync({
        pathname: '/trades',
        search: '?accounts=a',
        scope: null,
        pendingPick: null,
      }),
    ).toEqual({ action: 'noop' });

    // URL catches up to '' -> clears pendingPick
    expect(
      decideAccountScopeSync({
        pathname: '/trades',
        search: '',
        scope: null,
        pendingPick: null,
      }),
    ).toEqual({ action: 'clear-pending' });
  });

  it('adopts URL changes on deep link or browser back/forward', () => {
    expect(
      decideAccountScopeSync({
        pathname: '/reports',
        search: '?accounts=a,b',
        scope: null,
        pendingPick: undefined,
      }),
    ).toEqual({ action: 'adopt-url', nextScope: ['a', 'b'], rewriteUrl: false });
  });

  it('rewrites legacy ?account= links to canonical ?accounts=', () => {
    expect(
      decideAccountScopeSync({
        pathname: '/trades',
        search: '?account=acct-1',
        scope: null,
        pendingPick: undefined,
      }),
    ).toEqual({ action: 'adopt-url', nextScope: ['acct-1'], rewriteUrl: true });
  });
});
