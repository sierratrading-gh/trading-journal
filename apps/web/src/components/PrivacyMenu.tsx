import { useSelect } from 'downshift';
import { useTranslation } from 'react-i18next';
import { cx } from '../utils/cx';
import { usePrivacy } from '../state/PrivacyContext';
import styles from './PrivacyMenu.module.css';

const HIDE_ACCOUNTS = 'hideAccounts';
const HIDE_PNL = 'hidePnl';
const HIDE_EXEC_LABELS = 'hideExecutionLabels';

/**
 * Header privacy menu: an eye-toggle button that opens a dropdown of view privacy
 * options ("Hide account", "Hide P/L", and "Hide execution labels" — see
 * {@link usePrivacy}). Built on Downshift's `useSelect` like
 * {@link SelectMenu}/{@link ModelSplitButton}, so keyboard + click-outside match
 * the rest of the app; selecting an entry toggles it rather than picking a value.
 */
export function PrivacyMenu(): JSX.Element {
  const { t } = useTranslation();
  const { hideAccounts, setHideAccounts, hidePnl, setHidePnl, hideExecutionLabels, setHideExecutionLabels } =
    usePrivacy();

  const options: Record<string, { checked: boolean; toggle: () => void; label: string }> = {
    [HIDE_ACCOUNTS]: {
      checked: hideAccounts,
      toggle: () => setHideAccounts(!hideAccounts),
      label: t('privacy.hideAccount'),
    },
    [HIDE_PNL]: { checked: hidePnl, toggle: () => setHidePnl(!hidePnl), label: t('privacy.hidePnl') },
    [HIDE_EXEC_LABELS]: {
      checked: hideExecutionLabels,
      toggle: () => setHideExecutionLabels(!hideExecutionLabels),
      label: t('privacy.hideExecutionLabels'),
    },
  };
  const items = Object.keys(options);
  const checkedOf = (item: string): boolean => options[item]?.checked ?? false;
  const labelOf = (item: string): string => options[item]?.label ?? item;
  // Any privacy option active dims the eye, so the toggle state is visible at a glance.
  const anyOn = items.some(checkedOf);

  const { isOpen, getToggleButtonProps, getMenuProps, getItemProps, highlightedIndex } = useSelect({
    items,
    selectedItem: null,
    onSelectedItemChange: ({ selectedItem }) => {
      if (selectedItem) options[selectedItem]?.toggle();
    },
  });

  return (
    <div className="selectmenu">
      <button
        type="button"
        data-tour="privacy-menu"
        className={cx('btn', 'btn-sm', styles.toggle)}
        {...getToggleButtonProps({ 'aria-label': t('privacy.menu'), title: t('privacy.menu') })}
      >
        {anyOn ? <EyeOffIcon /> : <EyeIcon />}
      </button>
      <ul {...getMenuProps()} className={cx('selectmenu-list', 'card', styles.menu)} hidden={!isOpen}>
        {isOpen &&
          items.map((item, index) => (
            <li
              key={item}
              className={cx(
                'selectmenu-option',
                styles.option,
                highlightedIndex === index && 'highlighted',
                checkedOf(item) && 'selected',
              )}
              {...getItemProps({ item, index })}
              role="menuitemcheckbox"
              aria-checked={checkedOf(item)}
            >
              <span className={styles.check} aria-hidden>
                {checkedOf(item) ? '✓' : ''}
              </span>
              {labelOf(item)}
            </li>
          ))}
      </ul>
    </div>
  );
}

function EyeIcon(): JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon(): JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
      <line x1="1" y1="1" x2="23" y2="23" />
    </svg>
  );
}
