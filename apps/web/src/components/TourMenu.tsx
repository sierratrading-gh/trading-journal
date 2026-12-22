import { useSelect } from 'downshift';
import { useTranslation } from 'react-i18next';
import { cx } from '../utils/cx';
import { useTour } from '../tour/TourContext';
import { useToast } from '../state/ToastContext';
import { useSettings } from '../state/SettingsContext';
import styles from './TourMenu.module.css';

type MenuItemId = 'setupWizard' | 'replayPage' | 'replayWelcome' | 'resetAll' | 'toggleTips';

/**
 * Compact `?` header menu for replaying or managing the first-time product tours.
 * Built on Downshift's `useSelect` to match {@link PrivacyMenu}.
 */
export function TourMenu(): JSX.Element {
  const { t } = useTranslation();
  const { push } = useToast();
  const { openOnboarding } = useSettings();
  const { currentPageTrack, tipsEnabled, replayCurrentPage, replayTrack, resetAllTours, setTipsEnabled } =
    useTour();

  const items: MenuItemId[] = [
    'setupWizard',
    ...(currentPageTrack ? (['replayPage'] as const) : []),
    'replayWelcome',
    'resetAll',
    'toggleTips',
  ];

  const labels: Record<MenuItemId, string> = {
    setupWizard: t('tour.menu.setupWizard'),
    replayPage: t('tour.menu.replayPage'),
    replayWelcome: t('tour.menu.replayWelcome'),
    resetAll: t('tour.menu.resetAll'),
    toggleTips: t('tour.menu.showTips'),
  };

  const runAction = (item: MenuItemId) => {
    switch (item) {
      case 'setupWizard':
        openOnboarding();
        break;
      case 'replayPage':
        replayCurrentPage();
        break;
      case 'replayWelcome':
        replayTrack('welcome');
        break;
      case 'resetAll':
        void resetAllTours()
          .then(() => push('success', t('tour.toast.reset')))
          .catch(() => push('error', t('common.error')));
        break;
      case 'toggleTips':
        void setTipsEnabled(!tipsEnabled);
        break;
    }
  };

  const { isOpen, getToggleButtonProps, getMenuProps, getItemProps, highlightedIndex } = useSelect({
    items,
    selectedItem: null,
    onSelectedItemChange: ({ selectedItem }) => {
      if (selectedItem) runAction(selectedItem);
    },
  });

  return (
    <div className="selectmenu">
      <button
        type="button"
        data-tour="tour-menu"
        className={cx('btn', 'btn-sm', styles.toggle)}
        {...getToggleButtonProps({ 'aria-label': t('tour.menu.label'), title: t('tour.menu.label') })}
      >
        ?
      </button>
      <ul {...getMenuProps()} className={cx('selectmenu-list', 'card', styles.menu)} hidden={!isOpen}>
        {isOpen &&
          items.map((item, index) => {
            const isToggle = item === 'toggleTips';
            return (
              <li
                key={item}
                className={cx(
                  'selectmenu-option',
                  styles.option,
                  isToggle && styles.separator,
                  highlightedIndex === index && 'highlighted',
                  isToggle && tipsEnabled && 'selected',
                )}
                {...getItemProps({ item, index })}
                role={isToggle ? 'menuitemcheckbox' : 'menuitem'}
                aria-checked={isToggle ? tipsEnabled : undefined}
              >
                <span className={styles.check} aria-hidden="true">
                  {isToggle ? (tipsEnabled ? '✓' : '') : ''}
                </span>
                {labels[item]}
              </li>
            );
          })}
      </ul>
    </div>
  );
}
