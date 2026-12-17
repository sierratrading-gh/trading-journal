/**
 * Tiny classname joiner — combines CSS-Module class names with plain global
 * strings, dropping falsy values. Replaces the ad-hoc template-literal pattern
 * (`` `a ${cond ? 'b' : ''}` ``) now that modules return hashed names.
 *
 *   cx(styles.card, isOpen && styles.open, 'global-utility')
 */
export const cx = (...parts: Array<string | false | null | undefined>): string =>
  parts.filter(Boolean).join(' ');
