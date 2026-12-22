import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useMatch } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useSettings } from '../state/SettingsContext';
import { useAccountScope } from '../state/AccountScopeContext';
import { useServerEvents } from '../hooks/useServerEvents';
import { BRAND_DOMAIN, BRAND_NAME, BRAND_REPO_URL, BRAND_URL, SierraMark } from './BrandMark';
import { GlobalAccountPicker } from './GlobalAccountPicker';
import { PrivacyMenu } from './PrivacyMenu';
import { TourMenu } from './TourMenu';
import { OnboardingWizard } from './OnboardingWizard';
import { GlobalCsvDropOverlay } from './GlobalCsvDropOverlay';
import { MissingSetupBanner } from './MissingSetupBanner';
import { MissingSetupProvider } from '../state/MissingSetupContext';
import { TourOverlay } from '../tour/TourOverlay';

export function Layout(): JSX.Element {
  return (
    <MissingSetupProvider>
      <LayoutInner />
    </MissingSetupProvider>
  );
}

function LayoutInner(): JSX.Element {
  const { t } = useTranslation();
  const { settings, update } = useSettings();
  const { scopedTo } = useAccountScope();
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
        <div className="app-brand">
          <Link to="/" className="app-brand-mark" onClick={closeMenu} aria-label={t('app.title')}>
            <SierraMark size={24} />
          </Link>
          <div className="app-brand-text">
            <Link to="/" className="app-brand-title" onClick={closeMenu}>
              {t('app.title')}
            </Link>
            <a
              href={BRAND_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="app-brand-by"
              title={t('brand.visitWebsite')}
            >
              {t('brand.byDomain', { domain: BRAND_DOMAIN })}
            </a>
          </div>
        </div>
        <nav id="app-nav" className={`app-nav${menuOpen ? ' app-nav--open' : ''}`} data-tour="app-nav">
          <NavLink to={scopedTo('/cockpit')} className={navClass} onClick={closeMenu}>
            {t('nav.cockpit')}
          </NavLink>
          <NavLink to={scopedTo('/trades')} className={navClass} onClick={closeMenu}>
            {t('nav.trades')}
          </NavLink>
          <NavLink to={scopedTo('/calendar')} className={navClass} onClick={closeMenu}>
            {t('nav.calendar')}
          </NavLink>
          <NavLink to={scopedTo('/reports')} className={navClass} onClick={closeMenu}>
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
        <GlobalAccountPicker />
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
      <MissingSetupBanner />
      <main className={`app-main${wide ? ' app-main--wide' : ''}`}>
        <Outlet />
      </main>
      <footer className={`app-footer${wide ? ' app-footer--wide' : ''}`}>
        <span className="app-footer-brand">
          <SierraMark size={15} />
          <span>{t('app.title')}</span>
          <span className="app-footer-sep" aria-hidden="true">
            ·
          </span>
          <span>
            {t('brand.by')}{' '}
            <a href={BRAND_URL} target="_blank" rel="noopener noreferrer">
              {BRAND_NAME}
            </a>
          </span>
        </span>
        <span className="app-footer-links">
          <a href={BRAND_URL} target="_blank" rel="noopener noreferrer">
            {BRAND_DOMAIN}
          </a>
          <span className="app-footer-sep" aria-hidden="true">
            ·
          </span>
          <a href={BRAND_REPO_URL} target="_blank" rel="noopener noreferrer">
            {t('brand.github')}
          </a>
        </span>
      </footer>
      <OnboardingWizard />
      <GlobalCsvDropOverlay />
      <TourOverlay />
    </div>
  );
}
