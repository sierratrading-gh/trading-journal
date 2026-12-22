import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BROKER_CATALOG,
  getBrokerDescriptor,
  type BrokerCategory,
  type BrokerEnvironment,
  type BrokerId,
  type CreateBrokerConnectionDto,
  type TestBrokerConnectionResultDto,
} from '@trading-journal/shared';
import { api } from '../api/client';

export interface BrokerConnectFormProps {
  /** Default timezone pre-filled for brokers that use a statement timezone (e.g. IBKR Flex). */
  defaultTimezone?: string;
  /** Initial broker selection (defaults to 'tradovate'). */
  initialBrokerId?: BrokerId;
  /** Label for the primary submit button. */
  submitLabel?: string;
  /** Called with the validated connection payload when the user clicks Save / Stage. */
  onSubmit: (dto: CreateBrokerConnectionDto) => void | Promise<void>;
  /** Optional cancel callback. */
  onCancel?: () => void;
  /** Disables buttons while parent is saving. */
  busy?: boolean;
}

const CATEGORY_ORDER: BrokerCategory[] = ['futures', 'equities', 'crypto'];

export function BrokerConnectForm({
  defaultTimezone = 'America/New_York',
  initialBrokerId = 'tradovate',
  submitLabel,
  onSubmit,
  onCancel,
  busy = false,
}: BrokerConnectFormProps): JSX.Element {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<BrokerCategory | 'all'>('all');
  const [brokerId, setBrokerId] = useState<BrokerId>(initialBrokerId);

  const descriptor = getBrokerDescriptor(brokerId) ?? BROKER_CATALOG[0]!;

  const [label, setLabel] = useState('');
  const [environment, setEnvironment] = useState<BrokerEnvironment>(descriptor.defaultEnvironment);
  const [statementTimezone, setStatementTimezone] = useState(defaultTimezone);
  const [pollIntervalSec, setPollIntervalSec] = useState(String(descriptor.defaultPollSec));
  const [backfillDays, setBackfillDays] = useState('30');
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestBrokerConnectionResultDto | null>(null);

  const filteredBrokers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return BROKER_CATALOG.filter((b) => {
      if (category !== 'all' && b.category !== category) return false;
      if (!q) return true;
      return b.name.toLowerCase().includes(q) || b.id.toLowerCase().includes(q);
    });
  }, [search, category]);

  const selectBroker = (nextId: BrokerId): void => {
    const next = getBrokerDescriptor(nextId);
    if (!next) return;
    setBrokerId(next.id);
    setEnvironment(next.defaultEnvironment);
    setPollIntervalSec(String(next.defaultPollSec));
    setCreds({});
    setTestResult(null);
  };

  const missingRequired = descriptor.fields.some((f) => f.required && !(creds[f.key] ?? '').trim());

  const runTest = async (): Promise<void> => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testBrokerConnectionDraft({
        brokerId: descriptor.id,
        environment,
        statementTimezone,
        credentials: creds,
      });
      setTestResult(res);
    } catch {
      setTestResult({ ok: false, message: t('common.error') });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (): Promise<void> => {
    if (missingRequired) return;
    await onSubmit({
      brokerId: descriptor.id,
      label: label.trim() || descriptor.name,
      enabled: true,
      environment,
      statementTimezone: statementTimezone.trim() || 'UTC',
      pollIntervalSec: Math.max(5, Number.parseInt(pollIntervalSec, 10) || descriptor.defaultPollSec),
      backfillDays: Math.min(365, Math.max(1, Number.parseInt(backfillDays, 10) || 30)),
      credentials: creds,
    });
  };

  return (
    <div className="stack" style={{ gap: '12px' }}>
      <div className="row" style={{ gap: '8px', flexWrap: 'wrap' }}>
        <input
          type="search"
          className="input"
          style={{ flex: 1, minWidth: '180px' }}
          placeholder={t('settings.brokers.searchPlaceholder')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="segmented">
          <button type="button" className={category === 'all' ? 'active' : ''} onClick={() => setCategory('all')}>
            {t('settings.brokers.category.all')}
          </button>
          {CATEGORY_ORDER.map((cat) => (
            <button
              key={cat}
              type="button"
              className={category === cat ? 'active' : ''}
              onClick={() => setCategory(cat)}
            >
              {t(`settings.brokers.category.${cat}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <label htmlFor="bc-select">{t('settings.brokers.selectBroker')}</label>
        <select
          id="bc-select"
          className="input"
          value={brokerId}
          onChange={(e) => selectBroker(e.target.value as BrokerId)}
        >
          {filteredBrokers.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name} ({b.syncMode === 'websocket' ? 'Live WS' : 'API Poll'})
            </option>
          ))}
        </select>
        <p className="subtle" style={{ marginTop: '4px', fontSize: '0.82rem' }}>
          {descriptor.setupSummary}
        </p>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
        <div className="field">
          <label htmlFor="bc-label">{t('settings.brokers.connectionLabel')}</label>
          <input
            id="bc-label"
            className="input"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={descriptor.name}
          />
        </div>

        {descriptor.environments.length > 1 && (
          <div className="field">
            <label htmlFor="bc-env">{t('settings.brokers.environment')}</label>
            <select
              id="bc-env"
              className="input"
              value={environment}
              onChange={(e) => setEnvironment(e.target.value as BrokerEnvironment)}
            >
              {descriptor.environments.map((env) => (
                <option key={env} value={env}>
                  {env.toUpperCase()}
                </option>
              ))}
            </select>
          </div>
        )}

        {descriptor.usesStatementTimezone && (
          <div className="field">
            <label htmlFor="bc-tz">{t('settings.brokers.statementTimezone')}</label>
            <input
              id="bc-tz"
              className="input"
              value={statementTimezone}
              onChange={(e) => setStatementTimezone(e.target.value)}
              placeholder="America/New_York"
            />
          </div>
        )}

        <div className="field">
          <label htmlFor="bc-poll">{t('settings.brokers.pollSec')}</label>
          <input
            id="bc-poll"
            type="number"
            min={5}
            max={3600}
            className="input"
            value={pollIntervalSec}
            onChange={(e) => setPollIntervalSec(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="bc-backfill">{t('settings.brokers.backfillDays')}</label>
          <input
            id="bc-backfill"
            type="number"
            min={1}
            max={365}
            className="input"
            value={backfillDays}
            onChange={(e) => setBackfillDays(e.target.value)}
          />
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
        {descriptor.fields.map((field) => (
          <div key={field.key} className="field">
            <label htmlFor={`bc-field-${field.key}`}>
              {field.label} {field.required ? '*' : ''}
            </label>
            <input
              id={`bc-field-${field.key}`}
              type={field.secret ? 'password' : 'text'}
              autoComplete="off"
              className="input"
              value={creds[field.key] ?? ''}
              placeholder={field.placeholder ?? ''}
              onChange={(e) => setCreds((prev) => ({ ...prev, [field.key]: e.target.value }))}
            />
            {field.helpText && (
              <span className="subtle" style={{ fontSize: '0.78rem' }}>
                {field.helpText}
              </span>
            )}
          </div>
        ))}
      </div>

      {testResult && (
        <div
          className={`badge ${testResult.ok ? 'badge-success' : 'badge-danger'}`}
          style={{ padding: '6px 10px', whiteSpace: 'normal', alignSelf: 'flex-start' }}
        >
          {testResult.message}
        </div>
      )}

      <div className="row" style={{ gap: '8px', flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn btn-sm"
          disabled={missingRequired || testing || busy}
          onClick={() => void runTest()}
        >
          {testing ? t('common.loading') : t('settings.brokers.testConnection')}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={missingRequired || busy}
          onClick={() => void handleSubmit()}
        >
          {submitLabel ?? t('settings.brokers.saveConnection')}
        </button>
        {onCancel && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>
            {t('actions.cancel')}
          </button>
        )}
      </div>
    </div>
  );
}
