import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FloatingPortal,
  arrow as arrowMiddleware,
  autoUpdate,
  flip,
  offset,
  shift,
  useFloating,
} from '@floating-ui/react';
import { cx } from '../utils/cx';
import { isElementVisible, useTour } from './TourContext';
import styles from './TourOverlay.module.css';

interface CutoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const SPOTLIGHT_PAD = 6;
const HEADER_CLEARANCE = 72;
const DIALOG_CLEARANCE = 12;

function resolveTargetElement(target?: string, fallbackTarget?: string): HTMLElement | null {
  if (target) {
    const primary = document.querySelector(target);
    if (isElementVisible(primary)) return primary;
  }
  if (fallbackTarget) {
    const fallback = document.querySelector(fallbackTarget);
    if (isElementVisible(fallback)) return fallback;
  }
  return null;
}

function measureCutoutRect(el: HTMLElement): CutoutRect | null {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.round(Math.max(0, rect.left - SPOTLIGHT_PAD));
  const top = Math.round(Math.max(0, rect.top - SPOTLIGHT_PAD));
  const right = Math.round(Math.min(vw, rect.right + SPOTLIGHT_PAD));
  const bottom = Math.round(Math.min(vh, rect.bottom + SPOTLIGHT_PAD));
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  if (width === 0 || height === 0) return null;
  return { x: left, y: top, width, height };
}

function scrollTargetIntoView(el: HTMLElement, dialogHostSelector?: string): void {
  const dialogHost = dialogHostSelector ? el.closest<HTMLElement>(dialogHostSelector) : null;
  const topClearance = dialogHost ? DIALOG_CLEARANCE : HEADER_CLEARANCE;
  const bottomClearance = dialogHost ? DIALOG_CLEARANCE : 24;
  const rect = el.getBoundingClientRect();
  const offscreen =
    rect.top < topClearance ||
    rect.bottom > window.innerHeight - bottomClearance ||
    rect.left < 0 ||
    rect.right > window.innerWidth;
  if (!offscreen) return;

  // For cards taller than the usable viewport (e.g. Tilt Rules), align the top heading
  // cleanly beneath the sticky header (or dialog top) rather than centering the middle.
  const usableHeight = window.innerHeight - topClearance - (dialogHost ? 24 : 32);
  if (rect.height > usableHeight) {
    const deltaY = rect.top - topClearance - 8;
    if (Math.abs(deltaY) > 4) {
      if (dialogHost) {
        dialogHost.scrollBy({ top: deltaY, behavior: 'smooth' });
      } else {
        window.scrollBy({ top: deltaY, behavior: 'smooth' });
      }
    }
    return;
  }
  el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
}

function sameCutout(a: CutoutRect | null, b: CutoutRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function TourOverlay(): JSX.Element | null {
  const { t } = useTranslation();
  const { active, next, prev, dismissTrack, disableAll } = useTour();

  const maskId = useId();
  const titleId = useId();
  const bodyId = useId();

  const arrowRef = useRef<HTMLSpanElement | null>(null);
  const popoverElRef = useRef<HTMLDivElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  const [targetEl, setTargetEl] = useState<HTMLElement | null>(null);
  const [cutout, setCutout] = useState<CutoutRect | null>(null);
  const [floatingEl, setFloatingEl] = useState<HTMLDivElement | null>(null);

  const step = active ? active.steps[active.stepIndex] ?? null : null;

  const { refs, floatingStyles, middlewareData, placement, update, isPositioned } = useFloating({
    open: Boolean(active && step),
    placement: step?.placement ?? 'bottom',
    strategy: 'fixed',
    middleware: [
      offset(14),
      flip({ padding: 12 }),
      shift({ padding: 12 }),
      arrowMiddleware({ element: arrowRef, padding: 12 }),
    ],
  });

  const setFloatingRef = useCallback(
    (node: HTMLDivElement | null) => {
      popoverElRef.current = node;
      setFloatingEl(node);
      refs.setFloating(node);
    },
    [refs],
  );

  // Resolve target element & smoothly scroll it into view whenever the active step changes.
  useLayoutEffect(() => {
    if (!active || !step) {
      setTargetEl(null);
      setCutout(null);
      refs.setReference(null);
      return;
    }

    const el = resolveTargetElement(step.target, step.fallbackTarget);
    setTargetEl(el);
    refs.setReference(el);

    if (!el) {
      setCutout(null);
      return;
    }

    scrollTargetIntoView(el, active.track.dialogHostSelector);
    setCutout(measureCutoutRect(el));
  }, [active, step, refs]);

  // Keep both Floating UI popover and SVG spotlight cutout synchronized frame-by-frame.
  useEffect(() => {
    if (!active || !step || !targetEl || !floatingEl) return;
    const sync = () => {
      if (!targetEl.isConnected || !isElementVisible(targetEl)) {
        const nextEl = resolveTargetElement(step.target, step.fallbackTarget);
        setTargetEl(nextEl);
        refs.setReference(nextEl);
        const nextRect = nextEl ? measureCutoutRect(nextEl) : null;
        setCutout((prev) => (sameCutout(prev, nextRect) ? prev : nextRect));
        return;
      }
      void update();
      const nextRect = measureCutoutRect(targetEl);
      setCutout((prev) => (sameCutout(prev, nextRect) ? prev : nextRect));
    };
    const cleanup = autoUpdate(targetEl, floatingEl, sync, {
      ancestorScroll: true,
      ancestorResize: true,
      elementResize: true,
      layoutShift: true,
      animationFrame: true,
    });
    return cleanup;
  }, [active, step, targetEl, floatingEl, update, refs]);

  // Re-resolve target if viewport resizes across the desktop/mobile breakpoint.
  useEffect(() => {
    if (!active || !step) return;
    const onResize = () => {
      const el = resolveTargetElement(step.target, step.fallbackTarget);
      setTargetEl(el);
      refs.setReference(el);
      const nextRect = el ? measureCutoutRect(el) : null;
      setCutout((prev) => (sameCutout(prev, nextRect) ? prev : nextRect));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [active, step, refs]);

  // Capture-phase keyboard control: prevents TradeDetailPage / CalendarDayPage ←/→ navigation
  // and traps Tab focus inside the popover so hidden controls behind the backdrop stay unreachable.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        dismissTrack();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        next();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        prev();
      } else if (e.key === 'Tab' && popoverElRef.current) {
        const focusables = Array.from(
          popoverElRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const cur = document.activeElement;
        if (e.shiftKey) {
          if (cur === first || !popoverElRef.current.contains(cur)) {
            e.preventDefault();
            last.focus();
          }
        } else if (cur === last || !popoverElRef.current.contains(cur)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [active, next, prev, dismissTrack]);

  // Focus management: capture prior focus on open, focus popover as soon as FloatingPortal
  // mounts it (and on every step transition), and restore prior focus on close.
  useEffect(() => {
    const isOpen = Boolean(active && step);
    if (isOpen && !wasOpenRef.current) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      wasOpenRef.current = true;
    }
    if (isOpen && floatingEl) {
      floatingEl.focus({ preventScroll: true });
    } else if (!isOpen && wasOpenRef.current) {
      wasOpenRef.current = false;
      const prevEl = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prevEl && prevEl.isConnected) {
        prevEl.focus({ preventScroll: true });
      }
    }
  }, [active?.track.id, active?.stepIndex, active, step, floatingEl]);

  if (!active || !step) return null;

  const totalSteps = active.steps.length;
  const isFirst = active.stepIndex === 0;
  const isLast = active.stepIndex === totalSteps - 1;
  // Keep anchored to targetEl even while smooth scrolling brings it into the viewport so
  // the popover never flashes to centered-modal mode mid-scroll.
  const anchored = Boolean(targetEl);
  const side = placement.split('-')[0] as 'top' | 'bottom' | 'left' | 'right';
  const arrowPos = middlewareData.arrow;
  const showArrow = anchored && cutout !== null && isPositioned && (arrowPos?.x != null || arrowPos?.y != null);

  const blockEvent = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <FloatingPortal preserveTabOrder={false}>
      {/* Fullscreen blocking backdrop with SVG spotlight cutout (z-index: 500).
          Clicking outside the popover intentionally blocks underlying controls. */}
      <div
        className={styles.backdrop}
        data-tour-overlay="true"
        aria-hidden="true"
        onClick={blockEvent}
        onDoubleClick={blockEvent}
        onMouseDown={blockEvent}
        onPointerDown={blockEvent}
      >
        <svg className={styles.svg} width="100%" height="100%">
          <defs>
            <mask id={maskId}>
              <rect x="0" y="0" width="100%" height="100%" fill="white" />
              {cutout && (
                <rect
                  x={cutout.x}
                  y={cutout.y}
                  width={cutout.width}
                  height={cutout.height}
                  rx="8"
                  ry="8"
                  fill="black"
                />
              )}
            </mask>
          </defs>
          <rect
            x="0"
            y="0"
            width="100%"
            height="100%"
            className={styles.scrim}
            mask={`url(#${maskId})`}
          />
          {cutout && (
            <rect
              x={cutout.x}
              y={cutout.y}
              width={cutout.width}
              height={cutout.height}
              rx="8"
              ry="8"
              className={styles.ring}
            />
          )}
        </svg>
      </div>

      {/* Tour popover card (z-index: 510 — above backdrop & page modals, below OnboardingWizard at 1000). */}
      <div
        ref={setFloatingRef}
        className={cx(styles.popover, !anchored && styles.centered)}
        style={
          anchored
            ? { ...floatingStyles, opacity: isPositioned ? undefined : 0 }
            : undefined
        }
        data-tour-overlay="true"
        data-side={anchored ? side : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
      >
        {anchored && (
          <span
            ref={arrowRef}
            className={styles.arrow}
            style={{
              left: arrowPos?.x != null ? `${arrowPos.x}px` : '',
              top: arrowPos?.y != null ? `${arrowPos.y}px` : '',
              visibility: showArrow ? undefined : 'hidden',
            }}
          />
        )}

        <div className={styles.header}>
          <span className={styles.stepBadge}>
            {t('tour.stepCounter', { current: active.stepIndex + 1, total: totalSteps })}
          </span>
          <h3 id={titleId} className={styles.title}>
            {t(step.titleKey)}
          </h3>
          <button
            type="button"
            className={styles.closeBtn}
            onClick={dismissTrack}
            aria-label={t('tour.close')}
            title={t('tour.close')}
          >
            ×
          </button>
        </div>

        <p id={bodyId} className={styles.body}>
          {t(step.bodyKey)}
        </p>

        <div className={styles.footer}>
          <div className={styles.footerLeft}>
            <button type="button" className={styles.textBtn} onClick={dismissTrack}>
              {t('tour.skip')}
            </button>
            {step.showDisableAll && (
              <button type="button" className={styles.textBtn} onClick={() => void disableAll()}>
                {t('tour.skipAll')}
              </button>
            )}
          </div>
          <div className={styles.footerRight}>
            {!isFirst && (
              <button type="button" className="btn btn-sm" onClick={prev}>
                {t('tour.back')}
              </button>
            )}
            <button type="button" className="btn btn-sm btn-primary" onClick={next}>
              {isLast ? t('tour.done') : t('tour.next')}
            </button>
          </div>
        </div>
      </div>
    </FloatingPortal>
  );
}
