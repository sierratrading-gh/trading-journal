import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TagDto } from '@trading-journal/shared';
import { cx } from '../utils/cx';
import { TagOptionList } from './TagOptionList';
import styles from './tagPicker.module.css';

/** Gap kept between the popover and the viewport edge when it has to be nudged. */
const EDGE_MARGIN = 8;

/**
 * The "+" button plus its popover of available tags — the picker shared by the trade
 * header (strategy/emotion) and the Calendar Day emotion journal. Closes on outside
 * click or Escape.
 *
 * The panel sizes itself to its longest row rather than wrapping long tag names, so
 * it can be wider than its anchor; after opening we measure it and shift it back
 * inside the viewport if either edge would hang off.
 */
export function TagPickerPopover({
  available,
  selectedIds,
  disabled,
  onToggle,
  label,
}: {
  available: TagDto[];
  selectedIds: Set<string>;
  disabled: boolean;
  onToggle: (id: string) => void;
  /** Accessible name for the "+" button (e.g. "Add emotion"). */
  label: string;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) {
      setOffset(0);
      return;
    }
    const panel = panelRef.current;
    if (!panel) return;
    // Measure at the un-nudged position, then translate just enough to fit.
    const rect = panel.getBoundingClientRect();
    const overRight = rect.right - offset - (window.innerWidth - EDGE_MARGIN);
    const overLeft = EDGE_MARGIN - (rect.left - offset);
    const next = overRight > 0 ? -overRight : overLeft > 0 ? overLeft : 0;
    if (next !== offset) setOffset(next);
  }, [open, offset, available.length]);

  return (
    <div className={styles.tagAdd} ref={ref}>
      <button
        type="button"
        className={styles.tagAddBtn}
        onClick={() => setOpen((o) => !o)}
        aria-label={label}
        aria-expanded={open}
      >
        <span aria-hidden>+</span>
      </button>
      {open && (
        <div
          ref={panelRef}
          className={cx(styles.tagAddPanel, styles.tagAddPanelStart, 'card')}
          style={{ transform: offset ? `translateX(${offset}px)` : undefined }}
        >
          <TagOptionList
            available={available}
            selectedIds={selectedIds}
            disabled={disabled}
            onToggle={onToggle}
          />
        </div>
      )}
    </div>
  );
}
