import { useSelect } from 'downshift';
import { useTranslation } from 'react-i18next';
import type { AiModelOption } from '@trading-journal/shared';
import { cx } from '../utils/cx';
import styles from './ModelSplitButton.module.css';

interface Props {
  models: AiModelOption[];
  /** Currently-selected model id (highlighted in the menu). */
  selectedModel: string;
  /** Primary button label (e.g. "Analyze with AI" / "Re-analyze"). */
  label: string;
  busy: boolean;
  disabled?: boolean;
  /** Primary button: run with the current selectedModel. */
  onRun: () => void;
  /** Menu pick: choose a model and run the analysis with it. */
  onPickModel: (id: string) => void;
}

/**
 * A split button: the primary "Analyze" action plus a caret that opens the
 * provider's model list (grouped-button style). Built on Downshift's `useSelect`
 * like {@link SelectMenu}, so keyboard + click-outside behavior matches the app.
 */
export function ModelSplitButton({
  models,
  selectedModel,
  label,
  busy,
  disabled,
  onRun,
  onPickModel,
}: Props): JSX.Element {
  const { t } = useTranslation();
  const selectedItem = models.find((m) => m.id === selectedModel) ?? null;

  const { isOpen, getToggleButtonProps, getMenuProps, getItemProps, highlightedIndex } = useSelect({
    items: models,
    selectedItem,
    itemToString: (m) => m?.label ?? '',
    onSelectedItemChange: ({ selectedItem: next }) => {
      if (next) onPickModel(next.id);
    },
  });

  return (
    <div className={styles.splitButton}>
      <button
        type="button"
        className={cx('btn', 'btn-sm', 'btn-primary', styles.splitButtonMain)}
        onClick={onRun}
        disabled={busy || disabled}
      >
        {busy ? t('ai.analyzing') : label}
      </button>
      <button
        type="button"
        className={cx('btn', 'btn-sm', 'btn-primary', styles.splitButtonCaret)}
        disabled={busy || disabled}
        {...getToggleButtonProps({ 'aria-label': t('ai.chooseModel') })}
      >
        ▾
      </button>
      <ul {...getMenuProps()} className={cx('selectmenu-list', 'card', styles.splitButtonMenu)} hidden={!isOpen}>
        {isOpen &&
          models.map((m, i) => (
            <li
              key={m.id}
              className={`selectmenu-option${highlightedIndex === i ? ' highlighted' : ''}${
                m.id === selectedModel ? ' selected' : ''
              }`}
              {...getItemProps({ item: m, index: i })}
            >
              <span>{m.label}</span>
              <span
                className={cx(
                  'badge',
                  m.vision ? 'badge-status' : 'badge-warning',
                  'selectmenu-option-badge',
                )}
              >
                {m.vision ? t('ai.model.vision') : t('ai.model.textOnly')}
              </span>
            </li>
          ))}
      </ul>
    </div>
  );
}
