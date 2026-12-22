import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  BUILTIN_PROVIDER_IDS,
  getBrokerDescriptor,
  type BuiltinProviderId,
  type ConnectedProviderDto,
  type CreateBrokerConnectionDto,
  type IngestFillMode,
  type IngestKeyRevealDto,
  type SecretStateDto,
} from '@trading-journal/shared';
import { api } from '../../api/client';
import { useBrokerConnections, useDataProviders } from '../../hooks/queries';
import { useFormat } from '../../hooks/useFormat';
import { useSettings } from '../../state/SettingsContext';
import { useToast } from '../../state/ToastContext';
import { BrokerConnectForm } from '../../components/BrokerConnectForm';
import { InfoTip } from '../../components/InfoTip';
import { cx } from '../../utils/cx';
import styles from './ProvidersConfigSection.module.css';

const BUILTIN_SET = new Set<string>(BUILTIN_PROVIDER_IDS);

function formatMapToText(map: Record<string, string | number>): string {
  return Object.entries(map)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');
}

function parseStringMap(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of raw.split(/[,\n]+/)) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim().toUpperCase();
    const v = part.slice(idx + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}

function parseNumberMap(raw: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const part of raw.split(/[,\n]+/)) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim().toUpperCase();
    const n = Number(part.slice(idx + 1).trim());
    if (k && Number.isFinite(n) && n > 0) out[k] = n;
  }
  return out;
}

export function ProvidersConfigSection(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { settings, update } = useSettings();
  const { push } = useToast();
  const providersQuery = useDataProviders();
  const liveList = providersQuery.data ?? [];
  const liveById = new Map(liveList.map((p) => [p.id, p]));
  const externalProviders = liveList.filter((p) => !BUILTIN_SET.has(p.id));

  const [expanded, setExpanded] = useState<BuiltinProviderId | null>(null);
  const [refreshDelay, setRefreshDelay] = useState(String(settings.marketData.refreshDelayMin));

  useEffect(() => {
    setRefreshDelay(String(settings.marketData.refreshDelayMin));
  }, [settings.marketData.refreshDelayMin]);

  const toggleBuiltin = async (id: BuiltinProviderId, enabled: boolean): Promise<void> => {
    try {
      await update({ providers: { [id]: { enabled } } });
      push('success', t('settings.providers.saved'));
    } catch {
      push('error', t('common.error'));
    }
  };

  const saveRefreshDelay = async (): Promise<void> => {
    const n = Number.parseInt(refreshDelay, 10);
    if (!Number.isFinite(n) || n < 0) return;
    try {
      await update({ marketData: { refreshDelayMin: Math.min(240, Math.max(0, n)) } });
      push('success', t('settings.providers.saved'));
    } catch {
      push('error', t('common.error'));
    }
  };

  const healthBadge = (p: ConnectedProviderDto): string => {
    if (!p.online) return 'badge-status';
    if (p.status === 'error') return 'badge-danger';
    if (p.status === 'degraded') return 'badge-warning';
    return 'badge-success';
  };

  const pCfg = settings.providers;

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header">
          <h2>
            {t('settings.marketData.title')} <InfoTip k="info.settings.marketData" />
          </h2>
          <span className="spacer" />
          <span className={`badge ${settings.ingestConfigured ? 'badge-success' : 'badge-warning'}`}>
            {settings.ingestConfigured
              ? t('settings.providers.ingestConfigured')
              : t('settings.providers.ingestNotConfigured')}
          </span>
        </div>
        <div className="card-body stack">
          <p className="subtle">{t('settings.providers.managedSubtitle')}</p>

          <div className="stack">
            {BUILTIN_PROVIDER_IDS.map((id) => {
              const live = liveById.get(id);
              const enabled = pCfg[id].enabled;
              const isOpen = expanded === id;
              const kind =
                id === 'sierrachart-dtc' || id === 'csv-watcher' || id === 'broker-sync'
                  ? 'trade-activity'
                  : 'market-data';

              return (
                <div key={id} className={styles.providerCard}>
                  <div className={styles.providerHeader}>
                    <label className={styles.toggleLabel}>
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) => void toggleBuiltin(id, e.target.checked)}
                      />
                      <span className={styles.providerTitle}>{t(`settings.providers.builtin.${id}`)}</span>
                    </label>
                    <span className="badge">{t(`settings.providers.kind.${kind}`)}</span>
                    {live ? (
                      <span className={`badge ${healthBadge(live)}`}>
                        {live.online
                          ? t(`settings.providers.health.${live.status}`)
                          : t('settings.providers.offline')}
                      </span>
                    ) : (
                      <span className="badge badge-status">
                        {enabled ? t('settings.providers.starting') : t('settings.providers.disabled')}
                      </span>
                    )}
                    <span className="spacer" />
                    {live?.statusDetail && (
                      <span className="subtle cell-note" title={live.statusDetail}>
                        {live.statusDetail}
                      </span>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setExpanded(isOpen ? null : id)}
                    >
                      {isOpen ? t('common.close') : t('settings.providers.configure')}
                    </button>
                  </div>

                  {isOpen && (
                    <div className={styles.providerBody}>
                      {(id === 'databento-delayed' || id === 'databento-live') && (
                        <DatabentoForm
                          id={id}
                          dataset={pCfg[id].dataset}
                          sweepSec={pCfg[id].sweepSec}
                          apiKeyState={pCfg.databentoApiKey}
                        />
                      )}
                      {id === 'yahoo' && (
                        <YahooForm symbolMap={pCfg.yahoo.symbolMap} sweepSec={pCfg.yahoo.sweepSec} />
                      )}
                      {id === 'sierrachart-dtc' && (
                        <SierraChartDtcForm
                          cfg={pCfg['sierrachart-dtc']}
                          passwordState={pCfg.sierrachartDtcPassword}
                        />
                      )}
                      {id === 'csv-watcher' && <CsvWatcherForm cfg={pCfg['csv-watcher']} />}
                      {id === 'broker-sync' && <BrokerConnectionsPanel />}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {externalProviders.length > 0 && (
            <div className="stack">
              <h3>{t('settings.providers.externalConnectedTitle')}</h3>
              {externalProviders.map((p) => (
                <div
                  key={`${p.kind}:${p.id}`}
                  className={cx(styles.externalRow, !p.online && styles.externalRowOffline)}
                >
                  <span className={styles.providerTitle}>{p.name}</span>
                  <span className="badge">{t(`settings.providers.kind.${p.kind}`)}</span>
                  {p.resolutions.map((res) => (
                    <span key={res} className="badge badge-status">
                      {res}
                    </span>
                  ))}
                  {p.sameDay && <span className="badge badge-status">{t('settings.providers.sameDay')}</span>}
                  <span className={`badge ${healthBadge(p)}`}>
                    {p.online ? t(`settings.providers.health.${p.status}`) : t('settings.providers.offline')}
                  </span>
                  <span className="spacer" />
                  {p.statusDetail && (
                    <span className="subtle cell-note" title={p.statusDetail}>
                      {p.statusDetail}
                    </span>
                  )}
                  <span className="subtle">
                    {t('settings.providers.lastSeen', { when: f.dateTime(p.lastSeenAt) })}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="field">
            <div className="row" style={{ gap: '12px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div className="field" style={{ width: '240px' }}>
                <label htmlFor="md-refresh-delay">{t('settings.marketData.refreshDelay')}</label>
                <input
                  id="md-refresh-delay"
                  type="number"
                  min="0"
                  max="240"
                  step="1"
                  className="input"
                  value={refreshDelay}
                  onChange={(e) => setRefreshDelay(e.target.value)}
                />
              </div>
              {Number(refreshDelay) !== settings.marketData.refreshDelayMin && (
                <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveRefreshDelay()}>
                  {t('common.save')}
                </button>
              )}
            </div>
            <p className="subtle">{t('settings.marketData.refreshDelayHint')}</p>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2>{t('settings.brokers.title')}</h2>
        </div>
        <div className="card-body stack">
          <p className="subtle">{t('settings.brokers.subtitle')}</p>
          <BrokerConnectionsPanel />
        </div>
      </div>

      <IngestApiKeyCard />
    </div>
  );
}

function BrokerConnectionsPanel(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { settings } = useSettings();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const connsQuery = useBrokerConnections();
  const connections = connsQuery.data ?? [];

  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['brokerConnections'] });
  };

  const handleCreate = async (dto: CreateBrokerConnectionDto): Promise<void> => {
    setBusyId('new');
    try {
      await api.createBrokerConnection(dto);
      await refresh();
      setAdding(false);
      push('success', t('settings.brokers.saved'));
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusyId(null);
    }
  };

  const handleToggle = async (id: string, enabled: boolean): Promise<void> => {
    setBusyId(id);
    try {
      await api.updateBrokerConnection(id, { enabled });
      await refresh();
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusyId(null);
    }
  };

  const handleTest = async (id: string): Promise<void> => {
    setBusyId(id);
    try {
      const res = await api.testBrokerConnection(id);
      push(res.ok ? 'success' : 'error', res.message);
      await refresh();
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string): Promise<void> => {
    setBusyId(id);
    try {
      await api.deleteBrokerConnection(id);
      await refresh();
      push('success', t('settings.brokers.deleted'));
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="stack">
      {connections.length === 0 && !adding && (
        <p className="subtle">{t('settings.brokers.empty')}</p>
      )}

      {connections.map((conn) => {
        const desc = getBrokerDescriptor(conn.brokerId);
        const statusBadge =
          conn.lastStatus === 'healthy'
            ? 'badge-success'
            : conn.lastStatus === 'error'
              ? 'badge-danger'
              : 'badge-status';
        return (
          <div key={conn.id} className={styles.providerCard}>
            <div className={styles.providerHeader}>
              <label className={styles.toggleLabel}>
                <input
                  type="checkbox"
                  checked={conn.enabled}
                  disabled={busyId === conn.id}
                  onChange={(e) => void handleToggle(conn.id, e.target.checked)}
                />
                <span className={styles.providerTitle}>{conn.label}</span>
              </label>
              <span className="badge">{desc?.name ?? conn.brokerId}</span>
              <span className="badge badge-status">{conn.environment.toUpperCase()}</span>
              <span className={`badge ${statusBadge}`}>{conn.lastStatus}</span>
              <span className="spacer" />
              {conn.lastSyncAt && (
                <span className="subtle" style={{ fontSize: '0.8rem' }}>
                  {f.dateTime(conn.lastSyncAt)}
                </span>
              )}
              <button
                type="button"
                className="btn btn-sm"
                disabled={busyId === conn.id}
                onClick={() => void handleTest(conn.id)}
              >
                {t('settings.brokers.testConnection')}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busyId === conn.id}
                onClick={() => void handleDelete(conn.id)}
              >
                {t('actions.delete')}
              </button>
            </div>
            {conn.lastError && (
              <div className={styles.providerBody}>
                <span className="subtle" style={{ color: 'var(--danger, #e5534b)', fontSize: '0.82rem' }}>
                  {conn.lastError}
                </span>
              </div>
            )}
          </div>
        );
      })}

      {adding ? (
        <div className={styles.providerCard}>
          <div className={styles.providerBody}>
            <BrokerConnectForm
              defaultTimezone={settings.displayTimezone}
              busy={busyId === 'new'}
              onSubmit={handleCreate}
              onCancel={() => setAdding(false)}
            />
          </div>
        </div>
      ) : (
        <div>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => setAdding(true)}>
            {t('settings.brokers.addConnection')}
          </button>
        </div>
      )}
    </div>
  );
}

function DatabentoForm({
  id,
  dataset,
  sweepSec,
  apiKeyState,
}: {
  id: 'databento-delayed' | 'databento-live';
  dataset: string;
  sweepSec: number;
  apiKeyState: SecretStateDto;
}): JSX.Element {
  const { t } = useTranslation();
  const { update } = useSettings();
  const { push } = useToast();
  const [keyDraft, setKeyDraft] = useState('');
  const [dsDraft, setDsDraft] = useState(dataset);
  const [sweepDraft, setSweepDraft] = useState(String(sweepSec));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDsDraft(dataset);
    setSweepDraft(String(sweepSec));
  }, [dataset, sweepSec]);

  const saveKey = async (): Promise<void> => {
    if (!keyDraft.trim()) return;
    setBusy(true);
    try {
      await update({ providers: { databentoApiKey: keyDraft.trim() } });
      setKeyDraft('');
      push('success', t('settings.ai.keySaved'));
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const clearKey = async (): Promise<void> => {
    setBusy(true);
    try {
      await update({ providers: { databentoApiKey: null } });
      push('info', t('settings.ai.keyCleared'));
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const saveOpts = async (): Promise<void> => {
    setBusy(true);
    try {
      await update({
        providers: {
          [id]: {
            dataset: dsDraft.trim() || 'GLBX.MDP3',
            sweepSec: Math.max(10, Number(sweepDraft) || sweepSec),
          },
        },
      });
      push('success', t('settings.providers.saved'));
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="field">
        <div className={styles.keyRow}>
          <label htmlFor={`db-key-${id}`}>{t('settings.providers.databento.apiKey')}</label>
          {apiKeyState.configured ? (
            <span className="badge badge-success">
              {t('settings.secret.saved')} {apiKeyState.hint ?? ''}
            </span>
          ) : (
            <span className="badge badge-warning">{t('settings.secret.notSet')}</span>
          )}
        </div>
        <div className={styles.keyRow}>
          <input
            id={`db-key-${id}`}
            type="password"
            autoComplete="off"
            className={`input ${styles.keyInput}`}
            value={keyDraft}
            onChange={(e) => setKeyDraft(e.target.value)}
            placeholder={
              apiKeyState.configured ? t('settings.secret.replacePlaceholder') : 'db-...'
            }
          />
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || !keyDraft.trim()}
            onClick={() => void saveKey()}
          >
            {t('common.save')}
          </button>
          {apiKeyState.configured && (
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void clearKey()}>
              {t('settings.secret.clear')}
            </button>
          )}
        </div>
        <p className="subtle">{t('settings.providers.databento.apiKeyHint')}</p>
      </div>

      <div className={styles.formGrid}>
        <div className="field">
          <label htmlFor={`db-ds-${id}`}>{t('settings.providers.databento.dataset')}</label>
          <input
            id={`db-ds-${id}`}
            className="input"
            value={dsDraft}
            onChange={(e) => setDsDraft(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`db-sweep-${id}`}>{t('settings.providers.sweepSec')}</label>
          <input
            id={`db-sweep-${id}`}
            type="number"
            min="10"
            max="3600"
            className="input"
            value={sweepDraft}
            onChange={(e) => setSweepDraft(e.target.value)}
          />
        </div>
      </div>

      <div>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void saveOpts()}>
          {t('common.save')}
        </button>
      </div>
    </div>
  );
}

function YahooForm({
  symbolMap,
  sweepSec,
}: {
  symbolMap: Record<string, string>;
  sweepSec: number;
}): JSX.Element {
  const { t } = useTranslation();
  const { update } = useSettings();
  const { push } = useToast();
  const [mapDraft, setMapDraft] = useState(() => formatMapToText(symbolMap));
  const [sweepDraft, setSweepDraft] = useState(String(sweepSec));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setMapDraft(formatMapToText(symbolMap));
    setSweepDraft(String(sweepSec));
  }, [symbolMap, sweepSec]);

  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      await update({
        providers: {
          yahoo: {
            symbolMap: parseStringMap(mapDraft),
            sweepSec: Math.max(15, Number(sweepDraft) || 120),
          },
        },
      });
      push('success', t('settings.providers.saved'));
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className={styles.formGrid}>
        <div className="field">
          <label htmlFor="yahoo-map">{t('settings.providers.yahoo.symbolMap')}</label>
          <input
            id="yahoo-map"
            className="input"
            value={mapDraft}
            onChange={(e) => setMapDraft(e.target.value)}
            placeholder="FDAX=FDAX.DE, MES=MES=F"
          />
          <p className="subtle">{t('settings.providers.yahoo.symbolMapHint')}</p>
        </div>
        <div className="field">
          <label htmlFor="yahoo-sweep">{t('settings.providers.sweepSec')}</label>
          <input
            id="yahoo-sweep"
            type="number"
            min="15"
            max="3600"
            className="input"
            value={sweepDraft}
            onChange={(e) => setSweepDraft(e.target.value)}
          />
        </div>
      </div>
      <div>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save()}>
          {t('common.save')}
        </button>
      </div>
    </div>
  );
}

function SierraChartDtcForm({
  cfg,
  passwordState,
}: {
  cfg: ReturnType<typeof useSettings>['settings']['providers']['sierrachart-dtc'];
  passwordState: SecretStateDto;
}): JSX.Element {
  const { t } = useTranslation();
  const { update } = useSettings();
  const { push } = useToast();

  const [dtcHost, setDtcHost] = useState(cfg.dtcHost);
  const [dtcPort, setDtcPort] = useState(String(cfg.dtcPort));
  const [backfillDays, setBackfillDays] = useState(String(cfg.backfillDays));
  const [accounts, setAccounts] = useState(cfg.accounts.join(', '));
  const [priceScale, setPriceScale] = useState(cfg.priceScale);
  const [priceScales, setPriceScales] = useState(() => formatMapToText(cfg.priceScales));
  const [username, setUsername] = useState(cfg.username);
  const [passwordDraft, setPasswordDraft] = useState('');
  const [simAccountRegex, setSimAccountRegex] = useState(cfg.simAccountRegex);
  const [forceSim, setForceSim] = useState(cfg.forceSim);
  const [tls, setTls] = useState(cfg.tls);
  const [tlsInsecure, setTlsInsecure] = useState(cfg.tlsInsecure);
  const [skipEncodingRequest, setSkipEncodingRequest] = useState(cfg.skipEncodingRequest);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDtcHost(cfg.dtcHost);
    setDtcPort(String(cfg.dtcPort));
    setBackfillDays(String(cfg.backfillDays));
    setAccounts(cfg.accounts.join(', '));
    setPriceScale(cfg.priceScale);
    setPriceScales(formatMapToText(cfg.priceScales));
    setUsername(cfg.username);
    setSimAccountRegex(cfg.simAccountRegex);
    setForceSim(cfg.forceSim);
    setTls(cfg.tls);
    setTlsInsecure(cfg.tlsInsecure);
    setSkipEncodingRequest(cfg.skipEncodingRequest);
  }, [cfg]);

  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      await update({
        providers: {
          'sierrachart-dtc': {
            dtcHost: dtcHost.trim(),
            dtcPort: Math.min(65535, Math.max(1, Number.parseInt(dtcPort, 10) || 11099)),
            backfillDays: Math.min(365, Math.max(0, Number.parseInt(backfillDays, 10) || 0)),
            accounts: accounts
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            priceScale: priceScale.trim() || 'auto',
            priceScales: parseNumberMap(priceScales),
            username: username.trim(),
            simAccountRegex: simAccountRegex.trim(),
            forceSim,
            tls,
            tlsInsecure,
            skipEncodingRequest,
          },
          ...(passwordDraft.trim() ? { sierrachartDtcPassword: passwordDraft.trim() } : {}),
        },
      });
      setPasswordDraft('');
      push('success', t('settings.providers.saved'));
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const clearPassword = async (): Promise<void> => {
    setBusy(true);
    try {
      await update({ providers: { sierrachartDtcPassword: null } });
      push('info', t('settings.ai.keyCleared'));
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className={styles.formGrid}>
        <div className="field">
          <label htmlFor="dtc-port">{t('settings.providers.dtc.port')}</label>
          <input
            id="dtc-port"
            type="number"
            min="1"
            max="65535"
            className="input"
            value={dtcPort}
            onChange={(e) => setDtcPort(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="dtc-backfill">{t('settings.providers.dtc.backfillDays')}</label>
          <input
            id="dtc-backfill"
            type="number"
            min="0"
            max="365"
            className="input"
            value={backfillDays}
            onChange={(e) => setBackfillDays(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="dtc-host">{t('settings.providers.dtc.hostOverride')}</label>
          <input
            id="dtc-host"
            className="input"
            value={dtcHost}
            onChange={(e) => setDtcHost(e.target.value)}
            placeholder={t('settings.providers.dtc.hostPlaceholder')}
          />
        </div>
        <div className="field">
          <label htmlFor="dtc-accounts">{t('settings.providers.dtc.accounts')}</label>
          <input
            id="dtc-accounts"
            className="input"
            value={accounts}
            onChange={(e) => setAccounts(e.target.value)}
            placeholder={t('settings.providers.dtc.accountsPlaceholder')}
          />
        </div>
        <div className="field">
          <label htmlFor="dtc-price-scale">{t('settings.providers.priceScale')}</label>
          <input
            id="dtc-price-scale"
            className="input"
            value={priceScale}
            onChange={(e) => setPriceScale(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="dtc-price-scales">{t('settings.providers.dtc.priceScales')}</label>
          <input
            id="dtc-price-scales"
            className="input"
            value={priceScales}
            onChange={(e) => setPriceScales(e.target.value)}
            placeholder="ES=100, NQ=100"
          />
        </div>
        <div className="field">
          <label htmlFor="dtc-user">{t('settings.providers.dtc.username')}</label>
          <input
            id="dtc-user"
            className="input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="dtc-pass">
            {t('settings.providers.dtc.password')}{' '}
            {passwordState.configured && (
              <span className="badge badge-success">{passwordState.hint ?? ''}</span>
            )}
          </label>
          <div className={styles.keyRow}>
            <input
              id="dtc-pass"
              type="password"
              autoComplete="off"
              className="input"
              style={{ flex: 1 }}
              value={passwordDraft}
              onChange={(e) => setPasswordDraft(e.target.value)}
              placeholder={passwordState.configured ? t('settings.secret.replacePlaceholder') : ''}
            />
            {passwordState.configured && (
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void clearPassword()}>
                {t('settings.secret.clear')}
              </button>
            )}
          </div>
        </div>
        <div className="field">
          <label htmlFor="dtc-sim-regex">{t('settings.providers.dtc.simRegex')}</label>
          <input
            id="dtc-sim-regex"
            className="input"
            value={simAccountRegex}
            onChange={(e) => setSimAccountRegex(e.target.value)}
          />
        </div>
      </div>

      <div className="row" style={{ gap: '16px', flexWrap: 'wrap' }}>
        <label className={styles.toggleLabel}>
          <input type="checkbox" checked={forceSim} onChange={(e) => setForceSim(e.target.checked)} />
          {t('settings.providers.dtc.forceSim')}
        </label>
        <label className={styles.toggleLabel}>
          <input type="checkbox" checked={tls} onChange={(e) => setTls(e.target.checked)} />
          {t('settings.providers.dtc.tls')}
        </label>
        <label className={styles.toggleLabel}>
          <input type="checkbox" checked={tlsInsecure} onChange={(e) => setTlsInsecure(e.target.checked)} />
          {t('settings.providers.dtc.tlsInsecure')}
        </label>
        <label className={styles.toggleLabel}>
          <input
            type="checkbox"
            checked={skipEncodingRequest}
            onChange={(e) => setSkipEncodingRequest(e.target.checked)}
          />
          {t('settings.providers.dtc.skipEncoding')}
        </label>
      </div>

      <div>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save()}>
          {t('common.save')}
        </button>
      </div>
    </div>
  );
}

function CsvWatcherForm({
  cfg,
}: {
  cfg: ReturnType<typeof useSettings>['settings']['providers']['csv-watcher'];
}): JSX.Element {
  const { t } = useTranslation();
  const { update } = useSettings();
  const { push } = useToast();

  const [sourceTz, setSourceTz] = useState(cfg.sourceTz);
  const [priceScale, setPriceScale] = useState(cfg.priceScale);
  const [ingestMode, setIngestMode] = useState<IngestFillMode>(cfg.ingestMode);
  const [pollSec, setPollSec] = useState(String(cfg.pollSec));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setSourceTz(cfg.sourceTz);
    setPriceScale(cfg.priceScale);
    setIngestMode(cfg.ingestMode);
    setPollSec(String(cfg.pollSec));
  }, [cfg]);

  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      await update({
        providers: {
          'csv-watcher': {
            sourceTz: sourceTz.trim() || 'UTC',
            priceScale: priceScale.trim() || 'auto',
            ingestMode,
            pollSec: Math.max(0.5, Number(pollSec) || 5),
          },
        },
      });
      push('success', t('settings.providers.saved'));
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className={styles.formGrid}>
        <div className="field">
          <label htmlFor="csv-tz">{t('settings.providers.csv.sourceTz')}</label>
          <input
            id="csv-tz"
            className="input"
            value={sourceTz}
            onChange={(e) => setSourceTz(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="csv-scale">{t('settings.providers.priceScale')}</label>
          <input
            id="csv-scale"
            className="input"
            value={priceScale}
            onChange={(e) => setPriceScale(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="csv-mode">{t('settings.providers.csv.ingestMode')}</label>
          <select
            id="csv-mode"
            className="input"
            value={ingestMode}
            onChange={(e) => setIngestMode(e.target.value as IngestFillMode)}
          >
            <option value="backfill">backfill</option>
            <option value="live">live</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="csv-poll">{t('settings.providers.csv.pollSec')}</label>
          <input
            id="csv-poll"
            type="number"
            min="0.5"
            max="3600"
            step="0.5"
            className="input"
            value={pollSec}
            onChange={(e) => setPollSec(e.target.value)}
          />
        </div>
      </div>
      <div>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save()}>
          {t('common.save')}
        </button>
      </div>
    </div>
  );
}

export function IngestApiKeyCard(): JSX.Element {
  const { t } = useTranslation();
  const { push } = useToast();
  const [revealed, setRevealed] = useState<IngestKeyRevealDto | null>(null);
  const [loading, setLoading] = useState(false);

  const toggleReveal = async (): Promise<void> => {
    if (revealed) {
      setRevealed(null);
      return;
    }
    setLoading(true);
    try {
      const data = await api.getIngestKey();
      setRevealed(data);
    } catch {
      push('error', t('common.error'));
    } finally {
      setLoading(false);
    }
  };

  const copyKey = async (): Promise<void> => {
    try {
      const data = revealed ?? (await api.getIngestKey());
      if (!data.ingestApiKey) return;
      await navigator.clipboard.writeText(data.ingestApiKey);
      push('success', t('settings.providers.ingestKeyCopied'));
    } catch {
      push('error', t('common.error'));
    }
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.providers.externalKeyTitle')}</h2>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('settings.providers.externalKeySubtitle')}</p>
        <div className={styles.keyRow}>
          <button type="button" className="btn btn-sm" disabled={loading} onClick={() => void toggleReveal()}>
            {revealed ? t('settings.providers.hideKey') : t('settings.providers.revealKey')}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void copyKey()}>
            {t('settings.providers.copyKey')}
          </button>
        </div>
        {revealed && (
          <div className={styles.codeBox}>
            INGEST_API_KEY=&quot;{revealed.ingestApiKey}&quot;
          </div>
        )}
      </div>
    </div>
  );
}
