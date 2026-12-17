import { useSelect } from 'downshift';

export interface SelectOption {
  value: string;
  label: string;
  /** Optional trailing pill shown inside the dropdown option row. */
  badge?: string;
  badgeTone?: 'status' | 'warning';
}

interface Props {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  /** Accessible name for the toggle (there's no associated native <label>). */
  ariaLabel?: string;
  /** Compact sizing for dense toolbars (e.g. the chart interval picker). */
  size?: 'sm' | 'md';
}

/**
 * A small single-select dropdown built on Downshift's `useSelect`, styled to match
 * the app — unlike a native <select>, the open list is our own markup, not the
 * browser's chrome. Used for the symbol filter and the chart interval picker.
 */
export function SelectMenu({ value, options, onChange, ariaLabel, size = 'md' }: Props): JSX.Element {
  const selectedItem = options.find((o) => o.value === value) ?? null;

  const { isOpen, getToggleButtonProps, getMenuProps, getItemProps, highlightedIndex } = useSelect({
    items: options,
    selectedItem,
    itemToString: (o) => o?.label ?? '',
    onSelectedItemChange: ({ selectedItem: next }) => {
      if (next) onChange(next.value);
    },
  });

  return (
    <div className="selectmenu">
      <button
        type="button"
        className={`selectmenu-toggle${size === 'sm' ? ' selectmenu-toggle-sm' : ''}`}
        {...getToggleButtonProps({ 'aria-label': ariaLabel })}
      >
        <span className="selectmenu-value">{selectedItem?.label ?? ''}</span>
        <span className="subtle selectmenu-caret" aria-hidden>
          ▾
        </span>
      </button>
      <ul {...getMenuProps()} className="selectmenu-list card" hidden={!isOpen}>
        {isOpen &&
          options.map((option, index) => (
            <li
              key={option.value}
              className={`selectmenu-option${highlightedIndex === index ? ' highlighted' : ''}${
                option.value === value ? ' selected' : ''
              }`}
              {...getItemProps({ item: option, index })}
            >
              <span>{option.label}</span>
              {option.badge && (
                <span
                  className={`badge ${
                    option.badgeTone === 'warning' ? 'badge-warning' : 'badge-status'
                  } selectmenu-option-badge`}
                >
                  {option.badge}
                </span>
              )}
            </li>
          ))}
      </ul>
    </div>
  );
}
