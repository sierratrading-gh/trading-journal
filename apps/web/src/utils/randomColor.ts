/**
 * A random, reasonably vivid colour for new tags/playbooks so adding many
 * options in a row doesn't produce a wall of identical swatches.
 * Saturation/lightness are pinned to a band that stays legible on both themes.
 */
export function randomTagColor(): string {
  const hue = Math.floor(Math.random() * 360);
  const saturation = 55 + Math.random() * 25; // 55–80%
  const lightness = 48 + Math.random() * 12; // 48–60%
  return hslToHex(hue, saturation, lightness);
}

function hslToHex(h: number, s: number, l: number): string {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const channel = (n: number): string => {
    const k = (n + h / 30) % 12;
    const value = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * value)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}
