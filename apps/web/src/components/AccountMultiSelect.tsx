import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCombobox } from 'downshift';
import type { AccountDto } from '@trading-journal/shared';
import { usePrivacy } from '../state/PrivacyContext';

interface Props {
  accounts: AccountDto[];
  /** Selected account ids. */
  selected: string[];
  onChange: (ids: string[]) => void;
  /** Summary text when everything (or nothing) is selected, e.g. "All accounts". */
  emptyLabel: string;
  /** When true, renders dimmed and inert (e.g. on pages that always show all accounts). */
  disabled?: boolean;
  /** Tooltip shown when `disabled` is true. */
  disabledTitle?: string;
}

/**
 * Searchable multi-account dropdown (Downshift combobox + checkbox list), reused by
 * the Trades page and the Calendar. Type to filter; clicking or pressing Enter
 * toggles an account and keeps the panel open so several can be picked in one go.
 * Selection is tracked externally (the parent owns the URL/query state).
 */
export function AccountMultiSelect({
  accounts,
  selected,
  onChange,
  emptyLabel,
  disabled = false,
  disabledTitle,
}: Props): JSX.Element {
  const { t } = useTranslation();
  const { maskAccount } = usePrivacy();
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const selectedSet = new Set(selected);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? accounts.filter((a) => a.identifier.toLowerCase().includes(q)) : accounts;
  }, [accounts, query]);

  // "All accounts" reads better than "36 accounts" when everything is selected; an
  // explicit empty selection ("None") is shown distinctly so it can't be mistaken for
  // the all-accounts default (which is what filters the list down to nothing).
  const allSelected = accounts.length > 0 && selected.length >= accounts.length;
  const summary = allSelected
    ? emptyLabel
    : selected.length === 0
      ? t('calendar.filters.noneSelected')
      : selected.length === 1
        ? (maskAccount(accounts.find((a) => a.id === selected[0])?.identifier) || t('calendar.filters.nSelected', { count: 1 }))
        : t('calendar.filters.nSelected', { count: selected.length });

  const toggle = (id: string) => {
    const next = new Set(selectedSet);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange([...next]);
  };

  const { isOpen, getToggleButtonProps, getMenuProps, getInputProps, getItemProps, highlightedIndex } =
    useCombobox({
      items,
      inputValue: query,
      itemToString: (a) => a?.identifier ?? '',
      selectedItem: null,
      onInputValueChange: ({ inputValue }) => setQuery(inputValue ?? ''),
      stateReducer: (state, { type, changes }) => {
        switch (type) {
          case useCombobox.stateChangeTypes.InputKeyDownEnter:
          case useCombobox.stateChangeTypes.ItemClick:
            // Keep the panel open and the query intact across picks — selection is
            // tracked via the checkboxes, so this behaves like a filterable list.
            return {
              ...changes,
              isOpen: true,
              highlightedIndex: state.highlightedIndex,
              inputValue: state.inputValue,
            };
          default:
            return changes;
        }
      },
      onSelectedItemChange: ({ selectedItem }) => {
        if (selectedItem) toggle(selectedItem.id);
      },
    });

  // The panel can be opened via the toggle button, so move focus to the search
  // field when it opens (otherwise typing wouldn't reach the filter).
  useEffect(() => {
    if (isOpen) inputRef.current?.focus();
  }, [isOpen]);

  return (
    <div
      className="multiselect"
      style={disabled ? { opacity: 0.55 } : undefined}
      title={disabled ? disabledTitle : undefined}
    >
      <button
        type="button"
        className="multiselect-toggle"
        {...getToggleButtonProps({ disabled })}
        style={disabled ? { cursor: 'not-allowed' } : undefined}
      >
        <span>{summary}</span>
        <span className="subtle" aria-hidden>
          ▾
        </span>
      </button>
      <div className="multiselect-panel card" hidden={disabled || !isOpen}>
        <input
          {...getInputProps({ ref: inputRef })}
          className="input multiselect-search"
          placeholder={t('filters.searchAccounts')}
        />
        <div className="multiselect-actions">
          <button
            type="button"
            className="btn btn-sm"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onChange(accounts.map((a) => a.id))}
          >
            {t('calendar.filters.selectAll')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onChange([])}
          >
            {t('calendar.filters.selectNone')}
          </button>
        </div>
        <ul {...getMenuProps()} className="multiselect-list">
          {isOpen && items.length === 0 && (
            <li className="multiselect-empty subtle">{t('filters.noMatches')}</li>
          )}
          {isOpen &&
            items.map((a, index) => (
              <li
                key={a.id}
                className={`multiselect-row${highlightedIndex === index ? ' highlighted' : ''}`}
                {...getItemProps({ item: a, index })}
              >
                <input type="checkbox" checked={selectedSet.has(a.id)} readOnly tabIndex={-1} />
                <span>{maskAccount(a.identifier)}</span>
                <span className="subtle">{a.tradeCount}</span>
              </li>
            ))}
        </ul>
      </div>
    </div>
  );
}
