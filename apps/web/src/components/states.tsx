import { useTranslation } from 'react-i18next';

export function LoadingState(): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="center-state">
      <div className="spinner" />
      {t('common.loading')}
    </div>
  );
}

export function ErrorState({ onRetry }: { onRetry?: () => void }): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="center-state">
      <div>{t('common.error')}</div>
      {onRetry && (
        <button className="btn" onClick={onRetry}>
          {t('common.retry')}
        </button>
      )}
    </div>
  );
}

/** A muted placeholder. `compact` trims the padding for inline use inside small cards. */
export function EmptyState({ message, compact }: { message: string; compact?: boolean }): JSX.Element {
  return <div className={`center-state${compact ? ' center-state--compact' : ''}`}>{message}</div>;
}
