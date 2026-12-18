import { useTranslation } from 'react-i18next';
import { cx } from '../utils/cx';
import styles from './BrandMark.module.css';

export const BRAND_NAME = 'Sierra Trading';
export const BRAND_DOMAIN = 'sierra.trading';
export const BRAND_URL = 'https://sierra.trading';
export const BRAND_REPO_URL = 'https://github.com/sierratrading-gh/trading-journal';

interface SierraMarkProps {
  size?: number;
  className?: string;
}

/**
 * Minimal monochrome Sierra Trading mark: overlapping twin mountain peaks
 * resolving into an upward-sweeping breakout line (rising P/L), derived from
 * the Sierra Trading brand silhouette. Uses `currentColor` so it adapts
 * automatically to light and dark themes.
 */
export function SierraMark({ size = 16, className }: SierraMarkProps): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M1.5 15.4L7.4 7.2L12 10.5L13.4 8.8L17.1 11.5L22.4 7.8L17 14.4L13.4 11.7L6.6 16.8L10.5 12.2L7.5 10.1Z" />
    </svg>
  );
}

interface BrandStampProps {
  className?: string;
}

/**
 * Whisper-quiet attribution stamp (`[mark] sierra.trading`) placed inside
 * screenshot-heavy cards (Calendar, Reports, Charts) so tightly cropped shares
 * credit Sierra Trading without obstructing data or controls.
 */
export function BrandStamp({ className }: BrandStampProps): JSX.Element {
  const { t } = useTranslation();
  return (
    <a
      href={BRAND_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={cx(styles.brandStamp, className)}
      title={t('brand.visitWebsite')}
      aria-label={t('brand.visitWebsite')}
    >
      <SierraMark size={15} />
      <span>{BRAND_DOMAIN}</span>
    </a>
  );
}
