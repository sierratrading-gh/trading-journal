import type { TagDto, TagValence } from '@trading-journal/shared';

/** One rendered group of tags: positives, negatives, or the unclassified remainder. */
export interface TagGroup {
  /** Null = emotions the user hasn't classified yet (rendered last, unlabelled divider). */
  valence: TagValence | null;
  tags: TagDto[];
}

/**
 * Split emotion tags into the groups every emotion picker renders: positive first,
 * negative second, unclassified last. Empty groups are dropped so a picker only
 * shows a divider when there is something on both sides of it.
 */
export function groupByValence(tags: TagDto[]): TagGroup[] {
  const order: Array<TagValence | null> = ['positive', 'negative', null];
  return order
    .map((valence) => ({
      valence,
      tags: tags.filter((tg) => (tg.valence ?? null) === valence),
    }))
    .filter((g) => g.tags.length > 0);
}

/**
 * Sort a tag set for display: for emotions, positive → negative → unclassified, then
 * alphabetical inside each group. Other sets sort by name alone.
 */
export function sortTags(tags: TagDto[]): TagDto[] {
  const rank = (tg: TagDto): number =>
    tg.valence === 'positive' ? 0 : tg.valence === 'negative' ? 1 : 2;
  return [...tags].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
