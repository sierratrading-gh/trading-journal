import { useTranslation } from 'react-i18next';
import type { CockpitSettings } from '@trading-journal/shared';
import { useSettings } from '../../state/SettingsContext';
import { InfoTip } from '../../components/InfoTip';
import styles from './PlatformsTab.module.css';

export function PlatformsTab(): JSX.Element {
  return (
    <div className="stack">
      <SierraChartEnforcementSection />
    </div>
  );
}

/**
 * SierraChart-side enforcement (the ACSIL enforcer study): the master arm switch and
 * the global per-open-position risk / contract caps. Lives on its own Platforms page
 * so live platform integrations and execution guards stay separate from Cockpit rules.
 */
function SierraChartEnforcementSection(): JSX.Element {
  const { t } = useTranslation();
  const { settings, update } = useSettings();
  const c = settings.cockpit;
  const set = (patch: Partial<CockpitSettings>): void => void update({ cockpit: { ...c, ...patch } });

  return (
    <div className="card">
      <div className="card-header">
        <h2>
          {t('settings.cockpit.enforcement.title')} <InfoTip k="info.settings.cockpit.enforcement" />
        </h2>
        {c.enforcementEnabled && <span className="badge badge-danger">{t('settings.cockpit.enforcement.armed')}</span>}
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('settings.cockpit.enforcement.subtitle')}</p>

        <div className="field">
          <label className={styles.toggle}>
            <input
              type="checkbox"
              checked={c.enforcementEnabled}
              onChange={(e) => set({ enforcementEnabled: e.target.checked })}
            />
            <span>{t('settings.cockpit.enforcement.enable')}</span>
          </label>
          <p className="subtle">{t('settings.cockpit.enforcement.enable.hint')}</p>
        </div>

        <div className="settings-cols">
          <div className="field">
            <label htmlFor="ck-posrisk">{t('settings.cockpit.positionRisk')}</label>
            <input
              id="ck-posrisk"
              type="number"
              min="0"
              step="25"
              className="input"
              placeholder={t('settings.cockpit.defaultStop.none')}
              value={c.defaultMaxOpenPositionRiskUsd ?? ''}
              onChange={(e) =>
                set({
                  defaultMaxOpenPositionRiskUsd:
                    e.target.value === '' ? null : Math.max(0, Number(e.target.value)),
                })
              }
            />
            <p className="subtle">{t('settings.cockpit.positionRisk.hint')}</p>
          </div>
          <div className="field">
            <label htmlFor="ck-maxcontracts">{t('settings.cockpit.maxContracts')}</label>
            <input
              id="ck-maxcontracts"
              type="number"
              min="1"
              step="1"
              className="input"
              placeholder={t('settings.cockpit.maxContracts.none')}
              value={c.defaultMaxContracts ?? ''}
              onChange={(e) =>
                set({
                  defaultMaxContracts:
                    e.target.value === '' ? null : Math.max(1, Math.floor(Number(e.target.value))),
                })
              }
            />
            <p className="subtle">{t('settings.cockpit.maxContracts.hint')}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
