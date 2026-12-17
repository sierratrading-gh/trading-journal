import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FloatingPortal,
  arrow as arrowMiddleware,
  autoUpdate,
  flip,
  offset,
  shift,
  useClick,
  useDismiss,
  useFloating,
  useFocus,
  useHover,
  useInteractions,
  useRole,
  safePolygon,
} from '@floating-ui/react';
import styles from './InfoTip.module.css';

/**
 * The small "ⓘ" affordance that explains a card: what its numbers mean, how to
 * read them, or what a destructive control will actually do.
 *
 * Positioning/accessibility come from @floating-ui/react (portal + flip/shift so
 * the bubble never clips inside a scrolling card, `role="tooltip"` wired to the
 * trigger via aria-describedby). It opens on hover AND on focus/click, so it is
 * reachable by keyboard and usable on touch, and closes on Escape or outside press.
 *
 * Pass an i18n key (preferred — copy lives in `info.*`) or arbitrary children:
 *
 *   <InfoTip k="info.settings.appearance" />
 *   <InfoTip>{someDynamicText}</InfoTip>
 */
export function InfoTip({
  k,
  children,
  label,
}: {
  /** i18n key holding the tooltip body. Ignored when `children` is given. */
  k?: string;
  children?: ReactNode;
  /** Accessible name for the trigger; defaults to a generic "More information". */
  label?: string;
}): JSX.Element {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const arrowRef = useRef<HTMLSpanElement | null>(null);

  const { refs, floatingStyles, context, middlewareData, placement } = useFloating({
    open,
    onOpenChange: setOpen,
    placement: 'top',
    whileElementsMounted: autoUpdate,
    middleware: [offset(8), flip({ padding: 8 }), shift({ padding: 8 }), arrowMiddleware({ element: arrowRef })],
  });

  const { getReferenceProps, getFloatingProps } = useInteractions([
    // `safePolygon` lets the pointer travel from the icon into the bubble (so the
    // text stays selectable) without the tooltip closing underneath it.
    useHover(context, { move: false, delay: { open: 120, close: 60 }, handleClose: safePolygon() }),
    // `ignoreMouse` keeps a mouse click from toggling the bubble shut right after
    // hover opened it; touch and keyboard (where there is no hover) still open it.
    useClick(context, { ignoreMouse: true }),
    useFocus(context),
    useDismiss(context),
    useRole(context, { role: 'tooltip' }),
  ]);

  const side = placement.split('-')[0] as 'top' | 'bottom' | 'left' | 'right';
  const arrowPos = middlewareData.arrow;

  return (
    <>
      <button
        type="button"
        ref={refs.setReference}
        className={styles.trigger}
        data-open={open || undefined}
        aria-label={label ?? t('info.trigger')}
        {...getReferenceProps()}
      >
        i
      </button>
      {open && (
        <FloatingPortal>
          <div
            ref={refs.setFloating}
            className={styles.bubble}
            style={floatingStyles}
            data-side={side}
            {...getFloatingProps()}
          >
            {children ?? (k ? t(k) : null)}
            <span
              ref={arrowRef}
              className={styles.arrow}
              style={{ left: arrowPos?.x != null ? `${arrowPos.x}px` : '', top: arrowPos?.y != null ? `${arrowPos.y}px` : '' }}
            />
          </div>
        </FloatingPortal>
      )}
    </>
  );
}
