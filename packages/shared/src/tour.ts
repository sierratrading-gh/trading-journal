/**
 * First-time-use product tour settings, shared by the API settings store and the
 * frontend tour engine. Persisted under the `tour` key in `AppSetting` (no DB
 * migration needed).
 */

export const TOUR_TRACK_IDS = [
  'welcome',
  'trades',
  'trade-detail',
  'cockpit',
  'cockpit-preflight',
  'cockpit-close',
  'calendar',
  'calendar-day',
  'reports',
  'review-weekly',
  'review-leaks',
  'settings',
  'settings-cockpit',
] as const;

export type TourTrackId = (typeof TOUR_TRACK_IDS)[number];

const TRACK_ID_SET: ReadonlySet<string> = new Set<string>(TOUR_TRACK_IDS);

export interface TourSettings {
  /** When true, no product tour auto-starts on load/navigation (manual replay still works). */
  disabled: boolean;
  /** Track IDs already completed or dismissed by the user. */
  seenTracks: TourTrackId[];
}

export const DEFAULT_TOUR_SETTINGS: TourSettings = {
  disabled: false,
  seenTracks: [],
};

export function isTourTrackId(value: unknown): value is TourTrackId {
  return typeof value === 'string' && TRACK_ID_SET.has(value);
}

function sanitizeTrackIds(values: readonly unknown[]): TourTrackId[] {
  const seen = new Set<TourTrackId>();
  for (const v of values) {
    if (isTourTrackId(v)) seen.add(v);
  }
  return [...seen];
}

/**
 * Merge a partial/untrusted override over a base tour config.
 *
 * - `disabled` updates only when a boolean is supplied.
 * - `seenTracks` REPLACES (not unions) when an array is supplied, so resetting
 *   progress via `{ disabled: false, seenTracks: [] }` clears all seen tracks,
 *   while `{ disabled: true }` alone preserves existing progress.
 */
export function mergeTourSettings(base: TourSettings, override: unknown): TourSettings {
  const o =
    override && typeof override === 'object' && !Array.isArray(override)
      ? (override as Partial<Record<keyof TourSettings, unknown>>)
      : {};
  const disabled = typeof o.disabled === 'boolean' ? o.disabled : base.disabled;
  const seenTracks = Array.isArray(o.seenTracks)
    ? sanitizeTrackIds(o.seenTracks)
    : sanitizeTrackIds(base.seenTracks);
  return { disabled, seenTracks };
}
