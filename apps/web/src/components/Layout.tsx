import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useMatch } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useSettings } from '../state/SettingsContext';
import { useServerEvents } from '../hooks/useServerEvents';
import { PrivacyMenu } from './PrivacyMenu';
import { TourMenu } from './TourMenu';
import { OnboardingWizard } from './OnboardingWizard';
import { TourOverlay } from '../tour/TourOverlay';

export function Layout(): JSX.Element {
  const { t } = useTranslation();
  const { settings, update } = useSettings();
  const location = useLocation();
  useServerEvents(); // toast + refresh on import status changes

  // Mobile-only: the top nav collapses behind a hamburger toggle below 768px.
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);

  // Close the dropdown after any navigation so it never lingers over the new page.
  useEffect(() => setMenuOpen(false), [location.pathname]);

  const toggleTheme = () => void update({ theme: settings.theme === 'dark' ? 'light' : 'dark' });
  const navClass = ({ isActive }: { isActive: boolean }) => (isActive ? 'active' : undefined);

  // The trade detail, calendar day, and reports views run wide (main content +
  // a right-hand AI/side column), so they opt out of the standard narrow content
  // column up to a much larger max width. Each useMatch must be called
  // unconditionally (Rules of Hooks) — combine the results, not the calls.
  const wideTrade = useMatch('/trades/:id');
  const wideDay = useMatch('/calendar/:date');
  const wideReports = useMatch('/reports');
  const wide = wideTrade ?? wideDay ?? wideReports;

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-brand">{t('app.title')}</div>
        <nav id="app-nav" className={`app-nav${menuOpen ? ' app-nav--open' : ''}`} data-tour="app-nav">
          <NavLink to="/cockpit" className={navClass} onClick={closeMenu}>
            {t('nav.cockpit')}
          </NavLink>
          <NavLink to="/trades" className={navClass} onClick={closeMenu}>
            {t('nav.trades')}
          </NavLink>
          <NavLink to="/calendar" className={navClass} onClick={closeMenu}>
            {t('nav.calendar')}
          </NavLink>
          <NavLink to="/reports" className={navClass} onClick={closeMenu}>
            {t('nav.reports')}
          </NavLink>
          <NavLink to="/review" className={navClass} onClick={closeMenu}>
            {t('nav.review')}
          </NavLink>
          <NavLink to="/assistant" className={navClass} onClick={closeMenu}>
            {t('nav.assistant')}
          </NavLink>
          <NavLink to="/settings" className={navClass} onClick={closeMenu} data-tour="nav-settings">
            {t('nav.settings')}
          </NavLink>
        </nav>
        <div className="spacer" />
        <PrivacyMenu />
        <TourMenu />
        <button
          className="btn btn-sm"
          onClick={toggleTheme}
          aria-label={t('settings.theme')}
          title={t('settings.theme')}
        >
          {settings.theme === 'dark' ? '☀' : '☾'}
        </button>
        <button
          type="button"
          className="btn btn-sm nav-toggle"
          data-tour="nav-toggle"
          onClick={() => setMenuOpen((open) => !open)}
          aria-label={t('nav.menu')}
          aria-expanded={menuOpen}
          aria-controls="app-nav"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            {menuOpen ? (
              <>
                <line x1="6" y1="6" x2="18" y2="18" />
                <line x1="18" y1="6" x2="6" y2="18" />
              </>
            ) : (
              <>
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </>
            )}
          </svg>
        </button>
      </header>
      <main className={`app-main${wide ? ' app-main--wide' : ''}`}>
        <Outlet />
      </main>
      <OnboardingWizard />
      <TourOverlay />
    </div>
  );
}
