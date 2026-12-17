import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router-dom';
import type { TourTrackId } from '@trading-journal/shared';
import { useSettings } from '../state/SettingsContext';
import {
  findEligibleAutoTrack,
  getPageTrackForRoute,
  getRouteVisitKey,
  getTourSurfaceKey,
  getTourTrackById,
  resolveTrackSteps,
  type TourContextSnapshot,
  type TourStepDef,
  type TourTrackDef,
} from './tourConfig';

export interface ActiveTour {
  track: TourTrackDef;
  steps: TourStepDef[];
  stepIndex: number;
  manual: boolean;
}

interface TourContextValue {
  active: ActiveTour | null;
  currentPageTrack: TourTrackDef | null;
  tipsEnabled: boolean;
  next: () => void;
  prev: () => void;
  dismissTrack: () => void;
  disableAll: () => Promise<void>;
  setTipsEnabled: (enabled: boolean) => Promise<void>;
  replayTrack: (id: TourTrackId) => void;
  replayCurrentPage: () => void;
  resetAllTours: () => Promise<void>;
}

const TourContext = createContext<TourContextValue | null>(null);

function hasBlockingModal(allowedHostSelector?: string): boolean {
  const modals = document.querySelectorAll('[role="dialog"][aria-modal="true"]:not([data-tour-overlay])');
  for (const modal of modals) {
    if (allowedHostSelector && modal.matches(allowedHostSelector)) continue;
    return true;
  }
  return false;
}

export function isElementVisible(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isStepReachable(step: TourStepDef): boolean {
  if (!step.optional) return true;
  const hasPrimary = step.target ? isTargetVisible(step.target) : false;
  const hasFallback = step.fallbackTarget ? isTargetVisible(step.fallbackTarget) : false;
  return hasPrimary || hasFallback;
}

function isSelectorPresent(selector: string): boolean {
  return document.querySelector(selector) !== null;
}

function isTargetVisible(selector: string): boolean {
  return isElementVisible(document.querySelector(selector));
}

export function TourProvider({ children }: { children: ReactNode }): JSX.Element {
  const { settings, loaded, onboardingOpen, update } = useSettings();
  const location = useLocation();
  const [active, setActive] = useState<ActiveTour | null>(null);

  // Optimistic session guards prevent a just-dismissed tour from flickering back open
  // while PATCH /api/settings is still in flight (or if a transient network error occurs).
  const [localSeen, setLocalSeen] = useState<TourTrackId[]>([]);
  const [localDisabled, setLocalDisabled] = useState<boolean | null>(null);
  const [resetting, setResetting] = useState(false);

  // Enforces "max one auto-tour per surface visit": dismissing/finishing a tour on a surface
  // suppresses further auto-starts until the route visit or dialog-hosted phase changes.
  const visitKey = getRouteVisitKey(location.pathname, location.search);
  const lastDismissedSurfaceRef = useRef<string | null>(null);
  const prevVisitKeyRef = useRef<string>(visitKey);

  // Clear optimistic disabled once server state catches up.
  useEffect(() => {
    if (localDisabled !== null && settings.tour.disabled === localDisabled) {
      setLocalDisabled(null);
    }
  }, [localDisabled, settings.tour.disabled]);

  // Clear localSeen entries once they are reflected in server state.
  useEffect(() => {
    if (localSeen.length === 0) return;
    const serverSet = new Set(settings.tour.seenTracks);
    const remaining = localSeen.filter((id) => !serverSet.has(id));
    if (remaining.length !== localSeen.length) {
      setLocalSeen(remaining);
    }
  }, [localSeen, settings.tour.seenTracks]);

  const effectiveDisabled = localDisabled ?? settings.tour.disabled;
  const seenSet = useMemo(() => {
    const s = new Set<TourTrackId>(resetting ? [] : settings.tour.seenTracks);
    for (const id of localSeen) s.add(id);
    return s;
  }, [settings.tour.seenTracks, localSeen, resetting]);

  // Reset per-visit suppression and close any open tour on route change (e.g. Back/Forward,
  // or switching between historical `/cockpit?date=...` and live `/cockpit`).
  useEffect(() => {
    if (prevVisitKeyRef.current !== visitKey) {
      prevVisitKeyRef.current = visitKey;
      lastDismissedSurfaceRef.current = null;
      setActive(null);
    }
  }, [visitKey]);

  // If OnboardingWizard opens (or settings report needsOnboarding), close any active tour.
  useEffect(() => {
    if (onboardingOpen || (loaded && settings.needsOnboarding)) {
      setActive(null);
    }
  }, [onboardingOpen, loaded, settings.needsOnboarding]);

  // If a dialog-hosted tour's underlying wizard unmounts externally, close the tour so it
  // never stays orphaned over the underlying dashboard.
  useEffect(() => {
    const hostSelector = active?.track.dialogHostSelector;
    if (!hostSelector) return;
    const checkHost = () => {
      if (!isSelectorPresent(hostSelector)) setActive(null);
    };
    checkHost();
    const observer = new MutationObserver(checkHost);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-tour'],
    });
    return () => observer.disconnect();
  }, [active?.track.dialogHostSelector]);

  const snapshot = useMemo<TourContextSnapshot>(
    () => ({ pathname: location.pathname, search: location.search, settings }),
    [location.pathname, location.search, settings],
  );

  // Auto-start evaluator + rAF-debounced MutationObserver for async content, trades, and modals.
  useEffect(() => {
    if (!loaded || effectiveDisabled || resetting || active) return;
    if (onboardingOpen || settings.needsOnboarding) return;

    let rafId: number | null = null;
    let cancelled = false;

    const evaluate = () => {
      rafId = null;
      if (cancelled) return;
      const surfaceKey = getTourSurfaceKey(snapshot.pathname, snapshot.search, isSelectorPresent);
      if (lastDismissedSurfaceRef.current === surfaceKey) return;

      const track = findEligibleAutoTrack(
        snapshot,
        seenSet,
        isSelectorPresent,
        (candidate) => hasBlockingModal(candidate.dialogHostSelector),
      );
      if (!track) return;

      const steps = resolveTrackSteps(track, snapshot, isTargetVisible);
      if (steps.length === 0) return;

      setActive({ track, steps, stepIndex: 0, manual: false });
    };

    const schedule = () => {
      if (rafId !== null || cancelled) return;
      rafId = window.requestAnimationFrame(evaluate);
    };

    schedule();

    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['role', 'aria-modal', 'data-tour'],
    });

    return () => {
      cancelled = true;
      observer.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [
    loaded,
    effectiveDisabled,
    resetting,
    active,
    onboardingOpen,
    settings.needsOnboarding,
    visitKey,
    snapshot,
    seenSet,
  ]);

  const markTrackSeen = useCallback(
    (trackId: TourTrackId) => {
      if (seenSet.has(trackId)) return;
      const nextSeen = [...new Set<TourTrackId>([...seenSet, trackId])];
      setLocalSeen((prev) => (prev.includes(trackId) ? prev : [...prev, trackId]));
      void update({ tour: { seenTracks: nextSeen } }).catch(() => {
        // Optimistic localSeen keeps the track dismissed for this session.
      });
    },
    [seenSet, update],
  );

  const dismissTrack = useCallback(() => {
    if (!active) return;
    const trackId = active.track.id;
    // Only auto-started tours consume the current surface's one-auto-tour-per-visit budget;
    // manually replaying Welcome on an empty /cockpit board should not block the first-trade tour.
    if (!active.manual) {
      lastDismissedSurfaceRef.current = active.track.dialogHostSelector
        ? `${visitKey}#${trackId}`
        : getTourSurfaceKey(snapshot.pathname, snapshot.search, isSelectorPresent);
    }
    setActive(null);
    markTrackSeen(trackId);
  }, [active, visitKey, snapshot.pathname, snapshot.search, markTrackSeen]);

  const next = useCallback(() => {
    if (!active) return;
    for (let idx = active.stepIndex + 1; idx < active.steps.length; idx += 1) {
      const candidate = active.steps[idx];
      if (candidate && isStepReachable(candidate)) {
        setActive({ ...active, stepIndex: idx });
        return;
      }
    }
    dismissTrack();
  }, [active, dismissTrack]);

  const prev = useCallback(() => {
    if (!active || active.stepIndex <= 0) return;
    for (let idx = active.stepIndex - 1; idx >= 0; idx -= 1) {
      const candidate = active.steps[idx];
      if (candidate && isStepReachable(candidate)) {
        setActive({ ...active, stepIndex: idx });
        return;
      }
    }
  }, [active]);

  const disableAll = useCallback(async () => {
    lastDismissedSurfaceRef.current = getTourSurfaceKey(snapshot.pathname, snapshot.search, isSelectorPresent);
    setActive(null);
    setLocalDisabled(true);
    try {
      await update({ tour: { disabled: true } });
    } catch {
      // Keep disabled in-session if request fails.
    }
  }, [snapshot.pathname, snapshot.search, update]);

  const setTipsEnabled = useCallback(
    async (enabled: boolean) => {
      const nextDisabled = !enabled;
      // Don't abruptly auto-launch a tour while the user is still toggling the `?` menu.
      lastDismissedSurfaceRef.current = getTourSurfaceKey(snapshot.pathname, snapshot.search, isSelectorPresent);
      setLocalDisabled(nextDisabled);
      if (nextDisabled) setActive(null);
      try {
        await update({ tour: { disabled: nextDisabled } });
      } catch {
        // Leave optimistic state; user can retry.
      }
    },
    [snapshot.pathname, snapshot.search, update],
  );

  const replayTrack = useCallback(
    (id: TourTrackId) => {
      const track = getTourTrackById(id);
      if (!track) return;
      const steps = resolveTrackSteps(track, snapshot, isTargetVisible);
      if (steps.length === 0) return;
      setActive({ track, steps, stepIndex: 0, manual: true });
    },
    [snapshot],
  );

  const currentPageTrack = useMemo(
    () => getPageTrackForRoute(location.pathname, location.search),
    [location.pathname, location.search],
  );

  const replayCurrentPage = useCallback(() => {
    if (currentPageTrack) replayTrack(currentPageTrack.id);
  }, [currentPageTrack, replayTrack]);

  const resetAllTours = useCallback(async () => {
    setResetting(true);
    setActive(null);
    setLocalSeen([]);
    setLocalDisabled(false);
    // Don't ambush the current page (or bury the confirmation toast behind the backdrop);
    // tours will trigger cleanly on the next route navigation or page reload.
    lastDismissedSurfaceRef.current = getTourSurfaceKey(snapshot.pathname, snapshot.search, isSelectorPresent);
    try {
      await update({ tour: { disabled: false, seenTracks: [] } });
    } catch (err) {
      setLocalDisabled(null);
      throw err;
    } finally {
      setResetting(false);
    }
  }, [snapshot.pathname, snapshot.search, update]);

  const value = useMemo<TourContextValue>(
    () => ({
      active,
      currentPageTrack,
      tipsEnabled: !effectiveDisabled,
      next,
      prev,
      dismissTrack,
      disableAll,
      setTipsEnabled,
      replayTrack,
      replayCurrentPage,
      resetAllTours,
    }),
    [
      active,
      currentPageTrack,
      effectiveDisabled,
      next,
      prev,
      dismissTrack,
      disableAll,
      setTipsEnabled,
      replayTrack,
      replayCurrentPage,
      resetAllTours,
    ],
  );

  return <TourContext.Provider value={value}>{children}</TourContext.Provider>;
}

export function useTour(): TourContextValue {
  const ctx = useContext(TourContext);
  if (!ctx) throw new Error('useTour must be used within TourProvider');
  return ctx;
}
