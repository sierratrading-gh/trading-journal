import { useTranslation } from 'react-i18next';
import type { AiAnalysisDto } from '@trading-journal/shared';
import { useFormat } from '../hooks/useFormat';
import { Markdown } from './Markdown';
import { ListenButton } from './ListenButton';
import { cx } from '../utils/cx';
import styles from './AiAnalysisCard.module.css';

/**
 * Renders one saved AI analysis. Current rows carry markdown `content`; older rows
 * fall back to the legacy summary / sections / topPriority fields. The meta line
 * shows the model, time, and (when known) token usage + estimated cost.
 */
export function AiAnalysisCard({ analysis }: { analysis: AiAnalysisDto }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();

  const totalTokens =
    analysis.tokensIn !== null ? analysis.tokensIn + (analysis.tokensOut ?? 0) : null;
  const cost =
    analysis.costUsd !== null ? `~$${analysis.costUsd.toFixed(analysis.costUsd < 0.01 ? 4 : 2)}` : null;
  const speakText = analysis.content ?? analysis.summary ?? analysis.sections.flatMap((s) => [s.heading, ...s.points]).join('. ');

  return (
    <div className="stack">
      {analysis.content ? (
        <Markdown>{analysis.content}</Markdown>
      ) : (
        <>
          {analysis.summary && <p className={styles.aiSummary}>{analysis.summary}</p>}
          {analysis.topPriority && (
            <div className={styles.aiPriority}>
              <span className={styles.aiPriorityLabel}>{t('ai.topPriority')}</span>
              <span className={styles.aiPriorityText}>{analysis.topPriority}</span>
            </div>
          )}
          {analysis.sections.map((s, i) => (
            <div key={i} className={styles.aiSection}>
              <h4 className={styles.aiSectionHeading}>{s.heading}</h4>
              <ul className={styles.aiSectionPoints}>
                {s.points.map((p, j) => (
                  <li key={j}>{p}</li>
                ))}
              </ul>
            </div>
          ))}
        </>
      )}

      <div className="row" style={{ alignItems: 'center', gap: 'var(--space-2)' }}>
        <ListenButton text={speakText} />
        <div className={cx(styles.aiMeta, 'subtle')}>
          {t('ai.meta', { model: analysis.model, time: f.dateTime(analysis.createdAt) })}
          {totalTokens !== null && ` · ${totalTokens.toLocaleString()} tok`}
          {cost && ` · ${cost}`}
        </div>
      </div>
    </div>
  );
}
