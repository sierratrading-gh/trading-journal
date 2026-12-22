import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  REQUIRED_CANONICAL_FIELDS,
  type CanonicalField,
  type ColumnMapping,
  type ImportAccountOption,
  type ImportParseOptions,
  type ImportPreviewDto,
  type ImportTemplate,
} from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useToast } from '../state/ToastContext';
import { usePrivacy } from '../state/PrivacyContext';
import { useFormat } from '../hooks/useFormat';
import { cx } from '../utils/cx';
import { isSupportedCsvFile } from './GlobalCsvDropOverlay';
import styles from './ImportWizard.module.css';

/**
 * Optional canonical fields surfaced under "Advanced". `orderId` + `fillId` are the
 * dedup pair (Sierra: ServiceOrderID + FillExecutionServiceID); they replace the
 * legacy single `externalId` field. Commissions are not imported per fill — they're
 * configured per account/symbol via commission profiles (Settings → Commissions).
 */
const OPTIONAL_FIELDS: CanonicalField[] = ['orderId', 'fillId'];
const COMMON_TZ = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Madrid',
  'UTC',
];
const PREVIEW_DEBOUNCE_MS = 350;

/** Full IANA timezone list (when supported) with the current + common zones pinned on top. */
function timezoneOptions(current: string): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  let all: string[] = [];
  try {
    all = intl.supportedValuesOf ? intl.supportedValuesOf('timeZone') : [];
  } catch {
    all = [];
  }
  const pinned = [...new Set([current, ...COMMON_TZ])];
  return [...pinned, ...all.filter((z) => !pinned.includes(z))];
}

const splitVocab = (s: string): string[] =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

export interface ImportWizardProps {
  /** Pre-loaded file (e.g. from the global drag-and-drop overlay). Skips the idle dropzone. */
  initialFile?: File | null;
  /** Called after an import is queued successfully. */
  onImported?: () => void;
  /** Called when the user cancels (e.g. to close the hosting modal). */
  onCancel?: () => void;
  /** Omit the outer sunken card wrapper when already inside a modal body. */
  embedded?: boolean;
}

/**
 * Import wizard: drop a file → confirm the source timezone + column mapping (with a
 * live, server-computed preview) → import. When the server's suggested template maps
 * cleanly with zero errors, mapping controls collapse into a compact quick-confirm
 * summary for fast repeat intraday imports.
 */
export function ImportWizard({
  initialFile = null,
  onImported,
  onCancel,
  embedded = false,
}: ImportWizardProps = {}): JSX.Element {
  const { t } = useTranslation();
  const fmt = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const { maskAccount } = usePrivacy();
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedInitialFileRef = useRef<File | null>(null);

  const [dragging, setDragging] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreviewDto | null>(null);
  const [template, setTemplate] = useState<ImportTemplate | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingMapping, setEditingMapping] = useState(false);
  // Account selection: the distinct accounts in the file + the set chosen to import.
  const [accounts, setAccounts] = useState<ImportAccountOption[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const reset = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setFile(null);
    setPreview(null);
    setTemplate(null);
    setBusy(false);
    setEditingMapping(false);
    setAccounts(null);
    setSelected(new Set());
    if (inputRef.current) inputRef.current.value = '';
  }, []);

  // (Re)load the full account list whenever the file or the account-column/delimiter
  // changes (those affect which accounts the parser sees). Defaults to all selected.
  const accountColumn = template?.mapping.account;
  const delimiter = template?.options.delimiter;
  useEffect(() => {
    if (!file || !accountColumn) {
      setAccounts(null);
      return;
    }
    let cancelled = false;
    api
      .previewAccounts(file, template ?? undefined)
      .then((res) => {
        if (cancelled) return;
        setAccounts(res.accounts);
        setSelected(new Set(res.accounts.map((a) => a.identifier)));
      })
      .catch(() => {
        if (!cancelled) setAccounts(null);
      });
    return () => {
      cancelled = true;
    };
    // template is intentionally excluded — only account column + delimiter affect the scan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, accountColumn, delimiter]);

  const showError = useCallback(
    (err: unknown, fallback: string) =>
      push('error', err instanceof ApiRequestError ? fmt.message(err.payload) : t(fallback)),
    [push, fmt, t],
  );

  const startPreview = useCallback(
    async (f: File, cancelOnError = false) => {
      setFile(f);
      setEditingMapping(false);
      setBusy(true);
      try {
        const p = await api.previewImport(f);
        setPreview(p);
        setTemplate(p.suggestedTemplate);
      } catch (err) {
        showError(err, 'imports.previewError');
        reset();
        if (cancelOnError) onCancel?.();
      } finally {
        setBusy(false);
      }
    },
    [reset, showError, onCancel],
  );

  useEffect(() => {
    if (!initialFile || loadedInitialFileRef.current === initialFile) return;
    loadedInitialFileRef.current = initialFile;
    void startPreview(initialFile, true);
  }, [initialFile, startPreview]);

  // Re-run the preview (debounced) against the edited template so the table stays live.
  const repreview = useCallback((f: File, tpl: ImportTemplate) => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setBusy(true);
      api
        .previewImport(f, tpl)
        .then((p) => setPreview(p))
        .catch(() => undefined) // keep the last good preview on transient errors
        .finally(() => setBusy(false));
    }, PREVIEW_DEBOUNCE_MS);
  }, []);

  const updateTemplate = useCallback(
    (next: ImportTemplate) => {
      setTemplate(next);
      if (file) repreview(file, next);
    },
    [file, repreview],
  );

  const upload = useMutation({
    mutationFn: (vars: { file: File; template: ImportTemplate; accounts?: string[] }) =>
      api.uploadImport(vars.file, vars.template, vars.accounts),
    onSuccess: () => {
      push('info', t('toast.importQueued'));
      void queryClient.invalidateQueries({ queryKey: ['imports'] });
      reset();
      onImported?.();
    },
    onError: (err) => showError(err, 'common.error'),
  });

  const handleCancel = useCallback(() => {
    reset();
    onCancel?.();
  }, [reset, onCancel]);

  const onFiles = (files: FileList | null): void => {
    const f = files?.[0];
    if (!f) return;
    if (!isSupportedCsvFile(f)) {
      push('error', t('imports.unsupportedFile'));
      return;
    }
    void startPreview(f);
  };

  const requiredUnmapped = template
    ? REQUIRED_CANONICAL_FIELDS.some((field) => !template.mapping[field])
    : true;
  const noAccountSelected = accounts !== null && selected.size === 0;
  const canImport = Boolean(file && template && preview) && !requiredUnmapped && !noAccountSelected && !upload.isPending;
  const canQuickConfirm = Boolean(
    preview && !requiredUnmapped && preview.errorCount === 0 && preview.mappedPreview.length > 0,
  );
  const showFullConfig = editingMapping || !canQuickConfirm;

  const submitImport = useCallback(() => {
    if (!file || !template || !canImport) return;
    upload.mutate({ file, template, accounts: accounts ? [...selected] : undefined });
  }, [file, template, canImport, upload, accounts, selected]);

  // Allow Enter to confirm immediately in quick-confirm mode (unless focused on an
  // interactive control like a checkbox, button, or input).
  useEffect(() => {
    if (!file || !preview || !template || showFullConfig || !canImport) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target && target.closest('button, a, input, select, textarea, summary')) return;
      e.preventDefault();
      submitImport();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [file, preview, template, showFullConfig, canImport, submitImport]);

  // --- Idle: dropzone (or loading state when pre-loaded via initialFile) ----
  if (!file || !preview || !template) {
    if (initialFile) {
      return (
        <div className={styles.loadingInitial}>
          <span className="subtle">{t('common.loading')}</span>
        </div>
      );
    }
    return (
      <div
        className={`dropzone ${dragging ? 'drag' : ''}`}
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          onFiles(e.dataTransfer.files);
        }}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".csv,.txt,.tsv,.xml,.html,.htm,.xlsx,text/csv,text/plain,text/tab-separated-values,text/xml,application/xml,text/html,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          hidden
          onChange={(e) => onFiles(e.target.files)}
        />
        {busy ? t('common.loading') : t('imports.dropHint')}
      </div>
    );
  }

  // --- Configure ------------------------------------------------------------
  const options = template.options;
  const setOption = (patch: Partial<ImportParseOptions>): void =>
    updateTemplate({ ...template, options: { ...options, ...patch } });
  const setMapping = (field: CanonicalField, col: string): void => {
    const mapping: ColumnMapping = { ...template.mapping };
    if (col) mapping[field] = col;
    else delete mapping[field];
    updateTemplate({ ...template, mapping });
  };

  const toggleAccount = (identifier: string, on: boolean): void =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(identifier);
      else next.delete(identifier);
      return next;
    });

  const MapRow = ({ field }: { field: CanonicalField }): JSX.Element => {
    const required = REQUIRED_CANONICAL_FIELDS.includes(field);
    const invalid = required && !template.mapping[field];
    return (
      <tr>
        <td>
          {t(`imports.field.${field}`)}{' '}
          <span className="subtle">
            ({required ? t('imports.configure.required') : t('imports.configure.optional')})
          </span>
        </td>
        <td>
          <select
            className={`input${invalid ? ' invalid' : ''}`}
            value={template.mapping[field] ?? ''}
            onChange={(e) => setMapping(field, e.target.value)}
          >
            <option value="">{t('imports.configure.none')}</option>
            {preview.headers.map((h) => (
              <option key={h} value={h}>
                {h}
              </option>
            ))}
          </select>
        </td>
      </tr>
    );
  };

  const mappedRequiredCount = REQUIRED_CANONICAL_FIELDS.filter((field) => Boolean(template.mapping[field])).length;

  return (
    <div className={cx(!embedded && styles.importConfig, 'stack')}>
      <div className={styles.configHead}>
        <div>
          <strong>{file.name}</strong>
          <div className="subtle">
            {showFullConfig
              ? t('imports.configure.subtitle', { count: preview.rowCountEstimate })
              : t('imports.quick.subtitle', { count: preview.rowCountEstimate })}
          </div>
        </div>
        {!embedded && (
          <button className="btn btn-sm" onClick={handleCancel} disabled={upload.isPending}>
            {t('actions.cancel')}
          </button>
        )}
      </div>

      {preview.warnings && preview.warnings.length > 0 && (
        <div className="subtle" role="status" style={{ fontSize: '0.82rem' }}>
          {preview.warnings.join(' ')}
        </div>
      )}

      {!showFullConfig ? (
        <div className={styles.quickSummary}>
          <div className={styles.quickSummaryMeta}>
            {preview.detectedFormatLabel ? (
              <span className="badge badge-success">{preview.detectedFormatLabel}</span>
            ) : (
              <span className="badge badge-success">
                {t('imports.quick.fieldsMatched', {
                  matched: mappedRequiredCount,
                  total: REQUIRED_CANONICAL_FIELDS.length,
                })}
              </span>
            )}
            <span className="subtle">{options.sourceTimezone}</span>
            {(options.priceScale ?? 1) !== 1 && (
              <span className="subtle">÷{options.priceScale}</span>
            )}
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setEditingMapping(true)}
            disabled={upload.isPending}
          >
            {t('imports.quick.editMapping')}
          </button>
        </div>
      ) : (
        <>
          {canQuickConfirm && (
            <div className={styles.quickSummary}>
              <span className="subtle">{t('imports.quick.editingHint')}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setEditingMapping(false)}
                disabled={upload.isPending}
              >
                {t('imports.quick.hideMapping')}
              </button>
            </div>
          )}

          <div className="field">
            <label htmlFor="imp-tz">{t('imports.configure.timezone')}</label>
            <select
              id="imp-tz"
              className="input"
              value={options.sourceTimezone}
              onChange={(e) => setOption({ sourceTimezone: e.target.value })}
            >
              {timezoneOptions(options.sourceTimezone).map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
            <span className="hint">{t('imports.configure.timezoneHint')}</span>
          </div>

          <div className="field">
            <label>{t('imports.configure.mapping')}</label>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>{t('imports.configure.field')}</th>
                    <th>{t('imports.configure.column')}</th>
                  </tr>
                </thead>
                <tbody>
                  {REQUIRED_CANONICAL_FIELDS.map((field) => (
                    <MapRow key={field} field={field} />
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="field">
            <label htmlFor="imp-scale">{t('imports.configure.priceScale')}</label>
            <input
              id="imp-scale"
              className="input"
              type="number"
              min={1}
              step={1}
              value={options.priceScale ?? 1}
              onChange={(e) => setOption({ priceScale: Math.max(1, Number(e.target.value) || 1) })}
            />
            <span className="hint">{t('imports.configure.priceScaleHint')}</span>
          </div>
        </>
      )}

      {accounts && accounts.length > 0 && (
        <div className="field">
          <label>{t('imports.accounts.label')}</label>
          <div className={styles.importAccountsHead}>
            <span className={styles.hint}>
              {t('imports.accounts.selected', { count: selected.size, total: accounts.length })}
            </span>
            <span className="spacer" />
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setSelected(new Set(accounts.map((a) => a.identifier)))}
            >
              {t('imports.accounts.selectAll')}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setSelected(new Set())}>
              {t('imports.accounts.selectNone')}
            </button>
          </div>
          <div className={styles.importAccountsList}>
            {accounts.map((a) => (
              <label key={a.identifier} className={styles.importAccountRow}>
                <input
                  type="checkbox"
                  checked={selected.has(a.identifier)}
                  onChange={(e) => toggleAccount(a.identifier, e.target.checked)}
                />
                <span className={styles.importAccountId}>{maskAccount(a.identifier)}</span>
                <span className="subtle">
                  {t('imports.accounts.fills', { count: a.fillCount })} · {a.symbols.join(', ')}
                </span>
              </label>
            ))}
          </div>
          {noAccountSelected && (
            <div className="badge badge-warning">{t('imports.accounts.noneSelected')}</div>
          )}
        </div>
      )}

      {showFullConfig && (
        <details className={styles.advanced}>
          <summary>{t('imports.configure.advanced')}</summary>
          <div className="stack">
            <div className="field">
              <label>{t('imports.configure.optionalCols')}</label>
              <div className="table-wrap">
                <table className="data">
                  <tbody>
                    {OPTIONAL_FIELDS.map((field) => (
                      <MapRow key={field} field={field} />
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="field">
              <label htmlFor="imp-delim">{t('imports.configure.delimiter')}</label>
              <select
                id="imp-delim"
                className="input"
                value={options.delimiter}
                onChange={(e) => setOption({ delimiter: e.target.value })}
              >
                <option value={'\t'}>{t('imports.configure.delimiter.tab')}</option>
                <option value={','}>{t('imports.configure.delimiter.comma')}</option>
                <option value={';'}>{t('imports.configure.delimiter.semicolon')}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="imp-dec">{t('imports.configure.decimal')}</label>
              <select
                id="imp-dec"
                className="input"
                value={options.decimalSeparator}
                onChange={(e) => setOption({ decimalSeparator: e.target.value === ',' ? ',' : '.' })}
              >
                <option value=".">.</option>
                <option value=",">,</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="imp-buy">{t('imports.configure.buyValues')}</label>
              <input
                id="imp-buy"
                className="input"
                value={options.buyValues.join(', ')}
                onChange={(e) => setOption({ buyValues: splitVocab(e.target.value) })}
              />
            </div>
            <div className="field">
              <label htmlFor="imp-sell">{t('imports.configure.sellValues')}</label>
              <input
                id="imp-sell"
                className="input"
                value={options.sellValues.join(', ')}
                onChange={(e) => setOption({ sellValues: splitVocab(e.target.value) })}
              />
            </div>
          </div>
        </details>
      )}

      <div className="field">
        <label>
          {t('imports.configure.preview')}
          {busy && <span className="subtle"> …</span>}
        </label>
        {requiredUnmapped ? (
          <div className="badge badge-warning">{t('imports.configure.unmapped')}</div>
        ) : preview.mappedPreview.length === 0 ? (
          <div className="subtle">{t('imports.configure.previewEmpty')}</div>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>{t('detail.exec.time')}</th>
                  <th>{t('trades.col.account')}</th>
                  <th>{t('trades.col.contract')}</th>
                  <th>{t('detail.exec.side')}</th>
                  <th className="num">{t('detail.exec.qty')}</th>
                  <th className="num">{t('detail.exec.price')}</th>
                </tr>
              </thead>
              <tbody>
                {preview.mappedPreview.map((r, i) => (
                  <tr key={i}>
                    <td>{fmt.dateTime(r.execTimeUtc)}</td>
                    <td>{r.account}</td>
                    <td>{r.contractSymbol}</td>
                    <td>{t(`side.${r.side}`)}</td>
                    <td className="num">{r.qty}</td>
                    <td className="num">{fmt.price(r.price)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {preview.errorCount > 0 && !requiredUnmapped && (
          <span className={styles.hint}>{t('imports.configure.errorCount', { count: preview.errorCount })}</span>
        )}
      </div>

      <div className={styles.configActions}>
        <button className="btn" onClick={handleCancel} disabled={upload.isPending}>
          {t('actions.cancel')}
        </button>
        <button
          className="btn btn-primary"
          disabled={!canImport}
          onClick={submitImport}
        >
          {upload.isPending ? t('imports.uploading') : t('imports.configure.import')}
        </button>
      </div>
    </div>
  );
}
