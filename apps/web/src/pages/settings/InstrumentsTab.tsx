import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { type InstrumentDto } from '@trading-journal/shared';
import { api, ApiRequestError } from '../../api/client';
import {
  useInstruments,
  useSymbolGroups,
} from '../../hooks/queries';
import { useFormat } from '../../hooks/useFormat';
import { useToast } from '../../state/ToastContext';
import { EmptyState, ErrorState, LoadingState } from '../../components/states';
import { cx } from '../../utils/cx';
import styles from './InstrumentsTab.module.css';
import { InfoTip } from '../../components/InfoTip';

export function InstrumentsTab(): JSX.Element {
  return (
    <div className="stack">
      <InstrumentSpecsCard />
      <SymbolMappingCard />
    </div>
  );
}

/**
 * Contract specs editor: point value / tick size / currency / description per symbol
 * root. These drive every P/L figure, and a root must exist here before its fills can
 * be imported — so this is where the user adds new instruments or corrects a spec.
 */
function InstrumentSpecsCard(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const instruments = useInstruments();

  const onErr = (err: unknown): void =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));
  // A spec change can re-derive P/L across every surface, so invalidate broadly.
  const invalidate = (): void => {
    for (const key of ['instruments', 'trades', 'trade', 'calendarMonth', 'calendarDay', 'accounts']) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };

  const items = instruments.data ?? [];

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.instruments.title')} <InfoTip k="info.settings.instruments" /></h2>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('settings.instruments.subtitle')}</p>
        {instruments.isLoading ? (
          <LoadingState />
        ) : instruments.isError ? (
          <ErrorState onRetry={() => void instruments.refetch()} />
        ) : (
          <div className="table-wrap">
            <table className={cx('data', styles.instrumentSpecs)}>
              <thead>
                <tr>
                  <th>{t('instruments.col.symbol')}</th>
                  <th className="num">{t('instruments.col.pointValue')}</th>
                  <th className="num">{t('instruments.col.tickSize')}</th>
                  <th className="num">
                    {t('instruments.col.scratchTicks')} <InfoTip k="info.settings.scratchTicks" />
                  </th>
                  <th className="num">
                    {t('instruments.col.referenceRiskTicks')} <InfoTip k="info.settings.referenceRiskTicks" />
                  </th>
                  <th>{t('instruments.col.currency')}</th>
                  <th>{t('instruments.col.description')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="subtle">
                      {t('settings.instruments.empty')}
                    </td>
                  </tr>
                ) : (
                  items.map((inst) => (
                    <InstrumentRow key={inst.symbolRoot} inst={inst} onChanged={invalidate} onErr={onErr} />
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
        <InstrumentAddForm onCreated={invalidate} onErr={onErr} />
      </div>
    </div>
  );
}

function InstrumentRow({
  inst,
  onChanged,
  onErr,
}: {
  inst: InstrumentDto;
  onChanged: () => void;
  onErr: (err: unknown) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const [pointValue, setPointValue] = useState(String(inst.pointValue));
  const [tickSize, setTickSize] = useState(String(inst.tickSize));
  const [currency, setCurrency] = useState(inst.currency);
  const [description, setDescription] = useState(inst.description ?? '');
  // Blank ⇒ no per-instrument band; the global default in Settings → Cockpit applies.
  const [scratchTicks, setScratchTicks] = useState(inst.scratchTicks == null ? '' : String(inst.scratchTicks));
  // Estimated-R denominator. Blank ⇒ the median derived from this symbol's
  // stop-attributed trades (which drifts as new ones arrive — pin it to stop that).
  const [refRiskTicks, setRefRiskTicks] = useState(
    inst.referenceRiskTicks == null ? '' : String(inst.referenceRiskTicks),
  );

  // Re-sync local edits when the server copy changes (after a save, recompute, etc.).
  useEffect(() => {
    setPointValue(String(inst.pointValue));
    setTickSize(String(inst.tickSize));
    setCurrency(inst.currency);
    setDescription(inst.description ?? '');
    setScratchTicks(inst.scratchTicks == null ? '' : String(inst.scratchTicks));
    setRefRiskTicks(inst.referenceRiskTicks == null ? '' : String(inst.referenceRiskTicks));
  }, [inst]);

  const scratchTrimmed = scratchTicks.trim();
  const scratchValue = scratchTrimmed === '' ? null : Math.floor(Number(scratchTrimmed));
  const refRiskTrimmed = refRiskTicks.trim();
  const refRiskValue = refRiskTrimmed === '' ? null : Math.floor(Number(refRiskTrimmed));
  const dirty =
    String(inst.pointValue) !== pointValue ||
    String(inst.tickSize) !== tickSize ||
    inst.currency !== currency.trim() ||
    (inst.scratchTicks ?? null) !== scratchValue ||
    (inst.referenceRiskTicks ?? null) !== refRiskValue ||
    (inst.description ?? '') !== description.trim();
  const valid =
    Number(pointValue) > 0 &&
    Number(tickSize) > 0 &&
    currency.trim().length > 0 &&
    (scratchValue === null || (Number.isFinite(scratchValue) && scratchValue >= 0)) &&
    // A zero reference would leave estimates dividing by nothing — the API rejects it too.
    (refRiskValue === null || (Number.isFinite(refRiskValue) && refRiskValue >= 1));

  const save = useMutation({
    mutationFn: () =>
      api.updateInstrument(inst.symbolRoot, {
        pointValue: Number(pointValue),
        tickSize: Number(tickSize),
        currency: currency.trim(),
        scratchTicks: scratchValue,
        referenceRiskTicks: refRiskValue,
        description: description.trim() || null,
      }),
    onSuccess: onChanged,
    onError: onErr,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteInstrument(inst.symbolRoot),
    onSuccess: onChanged,
    onError: onErr,
  });

  return (
    <tr>
      <td>
        <strong>{inst.symbolRoot}</strong>
      </td>
      <td className="num">
        <input
          type="number"
          min="0"
          step="any"
          className="input"
          value={pointValue}
          onChange={(e) => setPointValue(e.target.value)}
        />
      </td>
      <td className="num">
        <input
          type="number"
          min="0"
          step="any"
          className="input"
          value={tickSize}
          onChange={(e) => setTickSize(e.target.value)}
        />
      </td>
      <td className="num">
        <input
          type="number"
          min="0"
          step="1"
          className="input"
          value={scratchTicks}
          placeholder={t('instruments.scratchTicksPlaceholder')}
          onChange={(e) => setScratchTicks(e.target.value)}
        />
      </td>
      <td className="num">
        <input
          type="number"
          min="1"
          step="1"
          className="input"
          value={refRiskTicks}
          placeholder={t('instruments.referenceRiskPlaceholder')}
          onChange={(e) => setRefRiskTicks(e.target.value)}
        />
      </td>
      <td>
        <input className="input" value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
      </td>
      <td className={styles.instrumentDesc}>
        <input
          className="input"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t('instruments.descriptionPlaceholder')}
        />
      </td>
      <td className={styles.instrumentRowActions}>
        <button
          className="btn btn-sm btn-primary"
          disabled={!dirty || !valid || save.isPending}
          onClick={() => save.mutate()}
        >
          {t('actions.save')}
        </button>
        <button
          className="btn btn-sm btn-danger"
          disabled={remove.isPending}
          onClick={() => {
            if (window.confirm(t('instruments.confirmDelete', { symbol: inst.symbolRoot }))) remove.mutate();
          }}
        >
          {t('actions.delete')}
        </button>
      </td>
    </tr>
  );
}

function InstrumentAddForm({
  onCreated,
  onErr,
}: {
  onCreated: () => void;
  onErr: (err: unknown) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const [symbolRoot, setSymbolRoot] = useState('');
  const [pointValue, setPointValue] = useState('');
  const [tickSize, setTickSize] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [description, setDescription] = useState('');
  // Optional: blank ⇒ the global scratch band from Settings → Cockpit.
  const [scratchTicks, setScratchTicks] = useState('');

  const scratchValue = scratchTicks.trim() === '' ? null : Math.floor(Number(scratchTicks));
  const valid =
    symbolRoot.trim().length > 0 &&
    Number(pointValue) > 0 &&
    Number(tickSize) > 0 &&
    (scratchValue === null || (Number.isFinite(scratchValue) && scratchValue >= 0));

  const create = useMutation({
    mutationFn: () =>
      api.createInstrument({
        symbolRoot: symbolRoot.trim().toUpperCase(),
        pointValue: Number(pointValue),
        tickSize: Number(tickSize),
        currency: currency.trim() || 'USD',
        scratchTicks: scratchValue,
        description: description.trim() || null,
      }),
    onSuccess: () => {
      setSymbolRoot('');
      setPointValue('');
      setTickSize('');
      setCurrency('USD');
      setDescription('');
      setScratchTicks('');
      onCreated();
    },
    onError: onErr,
  });

  return (
    <form
      className={styles.instrumentAdd}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) create.mutate();
      }}
    >
      <input
        className={cx('input', styles.instrumentAddSymbol)}
        value={symbolRoot}
        onChange={(e) => setSymbolRoot(e.target.value.toUpperCase())}
        placeholder={t('instruments.symbolPlaceholder')}
      />
      <input
        type="number"
        min="0"
        step="any"
        className="input"
        value={pointValue}
        onChange={(e) => setPointValue(e.target.value)}
        placeholder={t('instruments.col.pointValue')}
      />
      <input
        type="number"
        min="0"
        step="any"
        className="input"
        value={tickSize}
        onChange={(e) => setTickSize(e.target.value)}
        placeholder={t('instruments.col.tickSize')}
      />
      <input
        type="number"
        min="0"
        step="1"
        className="input"
        value={scratchTicks}
        onChange={(e) => setScratchTicks(e.target.value)}
        placeholder={t('instruments.col.scratchTicks')}
      />
      <input
        className="input"
        value={currency}
        onChange={(e) => setCurrency(e.target.value.toUpperCase())}
        placeholder={t('instruments.col.currency')}
      />
      <input
        className={cx('input', styles.instrumentAddDesc)}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder={t('instruments.descriptionPlaceholder')}
      />
      <button className="btn btn-sm btn-primary" type="submit" disabled={!valid || create.isPending}>
        {t('instruments.add')}
      </button>
    </form>
  );
}

/**
 * Symbol review panel: broker symbols grouped by the canonical contract they map to
 * (the download-once unit). Symbols that didn't auto-decode are flagged for review,
 * and any mapping can be overridden — useful when a broker uses an unusual format.
 */
function SymbolMappingCard(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const symbols = useSymbolGroups();

  const remap = useMutation({
    mutationFn: (vars: { rawSymbol: string; canonicalSymbol: string }) =>
      api.remapSymbol(vars.rawSymbol, vars.canonicalSymbol),
    onSuccess: (res) => {
      push('success', f.message(res.message));
      void queryClient.invalidateQueries({ queryKey: ['symbols'] });
      // Future fetches use the new canonical; existing trades' charts may change.
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const onRemap = (rawSymbol: string, current: string): void => {
    const next = window.prompt(t('symbols.remapPrompt', { raw: rawSymbol }), current);
    if (next && next.trim() && next.trim().toUpperCase() !== current.toUpperCase()) {
      remap.mutate({ rawSymbol, canonicalSymbol: next.trim() });
    }
  };

  const groups = symbols.data?.groups ?? [];

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.symbols.mappingTitle')} <InfoTip k="info.settings.symbols" /></h2>
      </div>
      <div className="card-body stack">
        {symbols.isLoading ? (
          <LoadingState />
        ) : symbols.isError ? (
          <ErrorState onRetry={() => void symbols.refetch()} />
        ) : groups.length === 0 ? (
          <EmptyState message={t('settings.symbols.empty')} />
        ) : (
          <>
            <p className="subtle">{t('symbols.subtitle')}</p>
            {groups.map((g) => (
              <div key={g.canonicalSymbol} className={styles.symbolGroup}>
                <div className={styles.symbolGroupHead}>
                  <strong>{g.canonicalSymbol}</strong>
                  <span className="subtle">{t('symbols.fills', { count: g.totalFills })}</span>
                </div>
                <div className={styles.symbolAliasList}>
                  {g.aliases.map((a) => (
                    <div key={a.rawSymbol} className={styles.symbolAliasRow}>
                      <span className={styles.symbolAliasRaw}>{a.rawSymbol}</span>
                      <span className="subtle">{t('symbols.fills', { count: a.fillCount })}</span>
                      {!a.decoded && <span className="badge badge-warning">{t('symbols.review')}</span>}
                      <span className="spacer" />
                      <button
                        className="btn btn-sm"
                        disabled={remap.isPending}
                        onClick={() => onRemap(a.rawSymbol, a.canonicalSymbol)}
                      >
                        {t('symbols.remap')}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
