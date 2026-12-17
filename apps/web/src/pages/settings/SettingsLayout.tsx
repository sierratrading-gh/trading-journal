import { NavLink, Outlet } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

const SETTINGS_TABS: Array<{ path: string; labelKey: string }> = [
  { path: '/settings/preferences', labelKey: 'settings.nav.preferences' },
  { path: '/settings/ai', labelKey: 'settings.nav.ai' },
  { path: '/settings/journaling', labelKey: 'settings.nav.journaling' },
  { path: '/settings/cockpit', labelKey: 'settings.nav.cockpit' },
  { path: '/settings/platforms', labelKey: 'settings.nav.platforms' },
  { path: '/settings/instruments', labelKey: 'settings.nav.instruments' },
  { path: '/settings/accounts', labelKey: 'settings.nav.accounts' },
  { path: '/settings/data', labelKey: 'settings.nav.data' },
  { path: '/settings/reconcile', labelKey: 'settings.nav.reconcile' },
];

export function SettingsLayout(): JSX.Element {
  const { t } = useTranslation();
  const navClass = ({ isActive }: { isActive: boolean }) => (isActive ? 'active' : undefined);

  return (
    <div className="stack">
      <div className="page-header">
        <h1>{t('settings.title')}</h1>
      </div>
      <div className="settings-shell">
        <nav className="settings-nav" aria-label={t('settings.title')} data-tour="settings-nav">
          {SETTINGS_TABS.map((tab) => {
            const slug = tab.path.split('/').pop() ?? '';
            return (
              <NavLink
                key={tab.path}
                to={tab.path}
                className={navClass}
                data-tour={`settings-tab-${slug}`}
              >
                {t(tab.labelKey)}
              </NavLink>
            );
          })}
        </nav>
        <div className="settings-content">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
