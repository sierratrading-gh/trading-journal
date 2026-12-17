import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TOUR_SETTINGS,
  TOUR_TRACK_IDS,
  isTourTrackId,
  mergeTourSettings,
  type TourSettings,
} from '../src/tour';

describe('tour settings', () => {
  it('starts enabled with no seen tracks by default', () => {
    expect(DEFAULT_TOUR_SETTINGS).toEqual({ disabled: false, seenTracks: [] });
  });

  it('validates known track IDs', () => {
    for (const id of TOUR_TRACK_IDS) {
      expect(isTourTrackId(id)).toBe(true);
    }
    expect(isTourTrackId('unknown-track')).toBe(false);
    expect(isTourTrackId(123)).toBe(false);
    expect(isTourTrackId(null)).toBe(false);
    expect(isTourTrackId(undefined)).toBe(false);
  });

  it('preserves base when override is null, undefined, primitive, or array', () => {
    const base: TourSettings = { disabled: true, seenTracks: ['welcome', 'trades'] };
    for (const bad of [null, undefined, 'nope', 42, ['welcome']]) {
      const merged = mergeTourSettings(base, bad);
      expect(merged).toEqual(base);
      expect(merged.seenTracks).not.toBe(base.seenTracks);
    }
  });

  it('preserves seenTracks when only disabled is patched', () => {
    const base: TourSettings = { disabled: false, seenTracks: ['welcome', 'cockpit'] };
    expect(mergeTourSettings(base, { disabled: true })).toEqual({
      disabled: true,
      seenTracks: ['welcome', 'cockpit'],
    });
    expect(mergeTourSettings({ disabled: true, seenTracks: ['welcome'] }, { disabled: false })).toEqual({
      disabled: false,
      seenTracks: ['welcome'],
    });
  });

  it('replaces seenTracks when an array is supplied, enabling reset to []', () => {
    const base: TourSettings = { disabled: true, seenTracks: ['welcome', 'trades', 'settings'] };
    expect(mergeTourSettings(base, { disabled: false, seenTracks: [] })).toEqual({
      disabled: false,
      seenTracks: [],
    });
    expect(mergeTourSettings(base, { seenTracks: ['welcome'] })).toEqual({
      disabled: true,
      seenTracks: ['welcome'],
    });
  });

  it('strips invalid IDs and deduplicates preserving order', () => {
    const merged = mergeTourSettings(DEFAULT_TOUR_SETTINGS, {
      seenTracks: ['welcome', 'bogus', 123, null, 'trades', 'welcome', 'settings-cockpit', 'trades'],
    });
    expect(merged).toEqual({
      disabled: false,
      seenTracks: ['welcome', 'trades', 'settings-cockpit'],
    });
  });

  it('ignores non-boolean disabled and non-array seenTracks', () => {
    const base: TourSettings = { disabled: true, seenTracks: ['welcome'] };
    expect(mergeTourSettings(base, { disabled: 'yes', seenTracks: 'welcome' })).toEqual(base);
  });
});
