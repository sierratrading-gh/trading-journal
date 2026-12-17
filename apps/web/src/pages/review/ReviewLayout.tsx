import { NavLink, Outlet } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

/**
 * The Review hub shell — the home for the first-class review objects:
 * the Weekly review ritual, and (Phase 4) the Leak register. Mirrors the Settings
 * sidebar layout. The sub-nav is hidden while there is only one destination and
 * appears automatically as the hub grows.
 */
const REVIEW_TABS: Array<{ path: string; labelKey: string }> = [
  { path: '/review/weekly', labelKey: 'review.nav.weekly' },
  { path: '/review/leaks', labelKey: 'review.nav.leaks' },
];

export function ReviewLayout(): JSX.Element {
  const { t } = useTranslation();
  const navClass = ({ isActive }: { isActive: boolean }): string | undefined => (isActive ? 'active' : undefined);

  return (
    <div className="stack">
      <div className="page-header">
        <h1>{t('review.title')}</h1>
      </div>
      {REVIEW_TABS.length > 1 ? (
        <div className="settings-shell">
          <nav className="settings-nav" aria-label={t('review.title')}>
            {REVIEW_TABS.map((tab) => (
              <NavLink key={tab.path} to={tab.path} className={navClass}>
                {t(tab.labelKey)}
              </NavLink>
            ))}
          </nav>
          <div className="settings-content">
            <Outlet />
          </div>
        </div>
      ) : (
        <Outlet />
      )}
    </div>
  );
}
