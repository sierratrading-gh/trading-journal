import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { COCKPIT_ALERT_TYPES, type CockpitAlertType, type CockpitSettings, type CockpitTiltSettings } from '@trading-journal/shared';
import { api, ApiRequestError } from '../../api/client';
import { useSettings } from '../../state/SettingsContext';
import { useToast } from '../../state/ToastContext';
import { useFormat } from '../../hooks/useFormat';
import { cx } from '../../utils/cx';
import styles from './CockpitTab.module.css';
import { InfoTip } from '../../components/InfoTip';

/** Hours 0..23 for the session-reset selector. */
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hh = (h: number): string => `${String(h).padStart(2, '0')}:00`;

export function CockpitTab(): JSX.Element {
  return (
    <div className="stack">
      <SessionSection />
      <TiltRulesSection />
      <IfThenSection />
    </div>
  );
}

/**
 * Implementation intentions: standing {when trigger → then response} rules.
 * When a tilt alert of the trigger fires, the Cockpit surfaces the trader's own response
 * at that moment (and they're rehearsed in pre-flight). Strongest pure-evidence intervention.
 */
function IfThenSection(): JSX.Element {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { push } = useToast();
  const f = useFormat();
  const q = useQuery({ queryKey: ['ifthen'], queryFn: () => api.getIfThens() });
  const refresh = (): void => void qc.invalidateQueries({ queryKey: ['ifthen'] });
  const onError = (err: unknown): void =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));

  const [trigger, setTrigger] = useState<CockpitAlertType>('revenge');
  const [response, setResponse] = useState('');

  const create = useMutation({
    mutationFn: () => api.createIfThen({ trigger, response: response.trim() }),
    onSuccess: () => {
      refresh();
      setResponse('');
    },
    onError,
  });
  const del = useMutation({ mutationFn: (id: string) => api.deleteIfThen(id), onSuccess: refresh, onError });
  const toggle = useMutation({
    mutationFn: (v: { id: string; active: boolean }) => api.updateIfThen(v.id, { active: v.active }),
    onSuccess: refresh,
    onError,
  });

  const items = q.data ?? [];

  return (
    <div className="card" data-tour="settings-cockpit-ifthen">
      <div className="card-header">
        <h2>{t('settings.cockpit.ifthen.title')} <InfoTip k="info.settings.cockpit.ifthen" /></h2>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('settings.cockpit.ifthen.subtitle')}</p>
        {items.map((it) => (
          <div key={it.id} className={styles.ifThenRow}>
            <input
              type="checkbox"
              checked={it.active}
              onChange={(e) => toggle.mutate({ id: it.id, active: e.target.checked })}
              aria-label={t('settings.cockpit.ifthen.active')}
            />
            <span className={cx(styles.ifThenText, !it.active && styles.ifThenInactive)}>
              <strong>{t('settings.cockpit.ifthen.when', { trigger: t(`leaks.type.${it.trigger}`) })}</strong> {it.response}
            </span>
            <button className="btn btn-sm" onClick={() => del.mutate(it.id)}>
              {t('actions.delete')}
            </button>
          </div>
        ))}
        <form
          className={styles.ifThenAdd}
          onSubmit={(e) => {
            e.preventDefault();
            if (response.trim()) create.mutate();
          }}
        >
          <select
            className="input"
            value={trigger}
            onChange={(e) => setTrigger(e.target.value as CockpitAlertType)}
            aria-label={t('settings.cockpit.ifthen.trigger')}
          >
            {COCKPIT_ALERT_TYPES.map((tp) => (
              <option key={tp} value={tp}>
                {t(`leaks.type.${tp}`)}
              </option>
            ))}
          </select>
          <input
            className="input"
            value={response}
            onChange={(e) => setResponse(e.target.value)}
            placeholder={t('settings.cockpit.ifthen.placeholder')}
          />
          <button type="submit" className="btn btn-primary" disabled={!response.trim() || create.isPending}>
            {t('settings.cockpit.ifthen.add')}
          </button>
        </form>
      </div>
    </div>
  );
}

function SessionSection(): JSX.Element {
  const { t } = useTranslation();
  const { settings, update } = useSettings();
  const c = settings.cockpit;
  const set = (patch: Partial<CockpitSettings>): void => void update({ cockpit: { ...c, ...patch } });

  return (
    <div className="card" data-tour="settings-cockpit-session">
      <div className="card-header">
        <h2>{t('settings.cockpit.session.title')} <InfoTip k="info.settings.cockpit.session" /></h2>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('settings.cockpit.session.subtitle')}</p>

        <div className="settings-cols">
          <div className="field">
            <label htmlFor="ck-reset">{t('settings.cockpit.sessionReset')}</label>
            <select
              id="ck-reset"
              className="input"
              value={c.sessionResetHour}
              onChange={(e) => set({ sessionResetHour: Number(e.target.value) })}
            >
              {HOURS.map((h) => (
                <option key={h} value={h}>
                  {h === 0 ? t('settings.cockpit.sessionReset.calendar') : hh(h)}
                </option>
              ))}
            </select>
            <p className="subtle">{t('settings.cockpit.sessionReset.hint')}</p>
          </div>

          <div className="field">
            <label htmlFor="ck-midday">{t('settings.cockpit.middayCheck')}</label>
            <input
              id="ck-midday"
              type="time"
              className="input"
              value={c.middayCheckTime}
              onChange={(e) => e.target.value && set({ middayCheckTime: e.target.value })}
            />
            <p className="subtle">{t('settings.cockpit.middayCheck.hint')}</p>
          </div>

          <div className="field">
            <label htmlFor="ck-cooldown">{t('settings.cockpit.cooldown')}</label>
            <input
              id="ck-cooldown"
              type="number"
              min="0"
              step="15"
              className="input"
              value={c.cooldownSec}
              onChange={(e) => set({ cooldownSec: Math.max(0, Number(e.target.value)) })}
            />
            <p className="subtle">{t('settings.cockpit.cooldown.hint')}</p>
          </div>

          <div className="field">
            <label htmlFor="ck-cooldown-trades">{t('settings.cockpit.cooldownMinTrades')}</label>
            <input
              id="ck-cooldown-trades"
              type="number"
              min="0"
              step="1"
              className="input"
              placeholder={t('settings.cockpit.cooldownWarmup.off')}
              value={c.cooldownMinTrades || ''}
              onChange={(e) => set({ cooldownMinTrades: Math.max(0, Math.floor(Number(e.target.value))) })}
            />
            <p className="subtle">{t('settings.cockpit.cooldownMinTrades.hint')}</p>
          </div>

          <div className="field">
            <label htmlFor="ck-cooldown-break">{t('settings.cockpit.cooldownResetBreak')}</label>
            <input
              id="ck-cooldown-break"
              type="number"
              min="0"
              step="5"
              className="input"
              placeholder={t('settings.cockpit.cooldownWarmup.off')}
              value={c.cooldownResetBreakMin || ''}
              disabled={!c.cooldownMinTrades}
              onChange={(e) => set({ cooldownResetBreakMin: Math.max(0, Math.floor(Number(e.target.value))) })}
            />
            <p className="subtle">{t('settings.cockpit.cooldownResetBreak.hint')}</p>
          </div>

          <div className="field">
            <label htmlFor="ck-defstop">{t('settings.cockpit.defaultStop')}</label>
            <input
              id="ck-defstop"
              type="number"
              min="0"
              step="50"
              className="input"
              placeholder={t('settings.cockpit.defaultStop.none')}
              value={c.defaultDailyMaxLossUsd ?? ''}
              onChange={(e) =>
                set({ defaultDailyMaxLossUsd: e.target.value === '' ? null : Math.max(0, Number(e.target.value)) })
              }
            />
            <p className="subtle">{t('settings.cockpit.defaultStop.hint')}</p>
          </div>
        </div>

        <label className={styles.aiToggle}>
          <input
            type="checkbox"
            checked={c.aiCheckinsEnabled}
            disabled={!settings.aiConfigured}
            onChange={(e) => set({ aiCheckinsEnabled: e.target.checked })}
          />
          <span>{t('settings.cockpit.aiCheckins')}</span>
        </label>
        <p className="subtle">
          {settings.aiConfigured
            ? t('settings.cockpit.aiCheckins.hint')
            : t('settings.cockpit.aiCheckins.unconfigured')}
        </p>

        <label className={styles.aiToggle}>
          <input
            type="checkbox"
            checked={c.confidenceReminderEnabled}
            onChange={(e) => set({ confidenceReminderEnabled: e.target.checked })}
          />
          <span>{t('settings.cockpit.confidenceReminder')}</span>
        </label>
        <p className="subtle">{t('settings.cockpit.confidenceReminder.hint')}</p>
      </div>
    </div>
  );
}

/** One tilt rule: a toggle plus (optionally) an inline numeric threshold. */
function Rule({
  enabled,
  onToggle,
  label,
  children,
}: {
  enabled: boolean;
  onToggle: (v: boolean) => void;
  label: string;
  children?: React.ReactNode;
}): JSX.Element {
  return (
    <div className={styles.rule}>
      <label className={styles.ruleToggle}>
        <input type="checkbox" checked={enabled} onChange={(e) => onToggle(e.target.checked)} />
        <span>{label}</span>
      </label>
      {children && (
        <div className={enabled ? styles.ruleConfig : `${styles.ruleConfig} ${styles.ruleConfigOff}`}>
          {children}
        </div>
      )}
    </div>
  );
}

function TiltRulesSection(): JSX.Element {
  const { t } = useTranslation();
  const { settings, update } = useSettings();
  const c = settings.cockpit;
  const tilt = c.tilt;
  const set = (patch: Partial<CockpitTiltSettings>): void =>
    void update({ cockpit: { ...c, tilt: { ...tilt, ...patch } } });

  const num = (value: number, onChange: (n: number) => void, min: number, step = 1): JSX.Element => (
    <input
      type="number"
      min={min}
      step={step}
      className={`input ${styles.ruleInput}`}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  );

  return (
    <div className="card" data-tour="settings-cockpit-tilt">
      <div className="card-header">
        <h2>{t('settings.cockpit.tilt.title')} <InfoTip k="info.settings.cockpit.tilt" /></h2>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('settings.cockpit.tilt.subtitle')}</p>

        <Rule
          enabled={tilt.revengeEnabled}
          onToggle={(v) => set({ revengeEnabled: v })}
          label={t('settings.cockpit.tilt.revenge')}
        >
          <span>{t('settings.cockpit.tilt.revenge.pre')}</span>
          {num(tilt.revengeWindowSec, (n) => set({ revengeWindowSec: Math.max(5, n) }), 5, 5)}
          <span>{t('settings.cockpit.tilt.revenge.post')}</span>
          {/* What counts as "a loss" for this rule — a scratch or a nick doesn't. */}
          <span>{t('settings.cockpit.tilt.revenge.scratch.pre')}</span>
          {num(tilt.revengeScratchTicks, (n) => set({ revengeScratchTicks: Math.max(0, n) }), 0)}
          <span>{t('settings.cockpit.tilt.revenge.scratch.post')}</span>
          <span>{t('settings.cockpit.tilt.revenge.minLoss.pre')}</span>
          {num(tilt.revengeMinLossUsd, (n) => set({ revengeMinLossUsd: Math.max(0, n) }), 0, 5)}
          <span>{t('settings.cockpit.tilt.revenge.minLoss.post')}</span>
        </Rule>

        <Rule
          enabled={tilt.sizeEscalationEnabled}
          onToggle={(v) => set({ sizeEscalationEnabled: v })}
          label={t('settings.cockpit.tilt.size')}
        >
          <span>{t('settings.cockpit.tilt.size.pre')}</span>
          {num(tilt.sizeEscalationPct, (n) => set({ sizeEscalationPct: Math.max(0, n) }), 0, 5)}
          <span>{t('settings.cockpit.tilt.size.post')}</span>
        </Rule>

        <Rule
          enabled={tilt.consecutiveLossesEnabled}
          onToggle={(v) => set({ consecutiveLossesEnabled: v })}
          label={t('settings.cockpit.tilt.streak')}
        >
          {num(tilt.maxConsecutiveLosses, (n) => set({ maxConsecutiveLosses: Math.max(2, n) }), 2)}
          <span>{t('settings.cockpit.tilt.streak.post')}</span>
        </Rule>

        <Rule
          enabled={tilt.dailyStopEnabled}
          onToggle={(v) => set({ dailyStopEnabled: v })}
          label={t('settings.cockpit.tilt.stop')}
        >
          <span>{t('settings.cockpit.tilt.stop.pre')}</span>
          {num(tilt.approachingStopPct, (n) => set({ approachingStopPct: Math.min(100, Math.max(1, n)) }), 1, 5)}
          <span>{t('settings.cockpit.tilt.stop.post')}</span>
        </Rule>

        <Rule
          enabled={tilt.overtradingEnabled}
          onToggle={(v) => set({ overtradingEnabled: v })}
          label={t('settings.cockpit.tilt.overtrading')}
        />
      </div>
    </div>
  );
}
