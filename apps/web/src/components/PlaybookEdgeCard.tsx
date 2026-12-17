import { useTranslation } from 'react-i18next';
import type { AnalyticsQuery, RuleEdgeSide } from '@trading-journal/shared';
import { usePlaybookEdge } from '../hooks/queries';
import { useFormat } from '../hooks/useFormat';
import { EmptyState } from './states';
import { InfoTip } from './InfoTip';
import { MaskedPnl } from './values';
import styles from './PlaybookEdgeCard.module.css';

/**
 * The followed-vs-broken expectancy split per playbook rule — the analytic
 * that carries Edgewonk's value. Per setup, each rule shows how the trades that FOLLOWED it
 * did versus those that BROKE it, and the dollar edge of obeying it. Each side is shown only
 * once it clears the minimum sample; the empty state stands in when nothing qualifies.
 */
export function PlaybookEdgeCard({
  query,
  currency,
}: {
  query: AnalyticsQuery;
  currency?: string;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const edge = usePlaybookEdge(query);
  const playbooks = edge.data ?? [];
  const cur = currency ?? 'USD';

  const side = (s: RuleEdgeSide | null): JSX.Element => {
    if (!s) return <span className="subtle">{t('reports.playbookEdge.tooFew')}</span>;
    const cls = s.expectancyUsd > 0 ? 'pnl-positive' : s.expectancyUsd < 0 ? 'pnl-negative' : undefined;
    return (
      <span>
        <MaskedPnl><span className={cls}>{f.currency(s.expectancyUsd, cur)}</span></MaskedPnl>{' '}
        <span className="subtle">
          {t('reports.playbookEdge.meta', { n: s.n, win: f.percent(s.winRate) })}
          {s.avgR !== null ? ` · ${f.number(s.avgR, 2)}R` : ''}
        </span>
      </span>
    );
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('reports.section.playbookEdge')} <InfoTip k="reports.playbookEdge.hint" /></h2>
      </div>
      <div className="card-body">
        {playbooks.length === 0 ? (
          <EmptyState message={t('reports.playbookEdge.empty')} />
        ) : (
          <div className="stack">
            {playbooks.map((pb) => (
              <div key={pb.playbookId} className={styles.playbook}>
                <h3 className={styles.name}>
                  <span className={styles.dot} style={{ background: pb.playbookColor ?? 'var(--color-border)' }} />
                  {pb.playbookName}
                </h3>
                <div className="table-wrap">
                  <table className="data">
                    <thead>
                      <tr>
                        <th>{t('reports.playbookEdge.col.rule')}</th>
                        <th>{t('reports.playbookEdge.col.followed')}</th>
                        <th>{t('reports.playbookEdge.col.broken')}</th>
                        <th className="num">{t('reports.playbookEdge.col.edge')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pb.rules.map((r) => (
                        <tr key={r.ruleId}>
                          <td>{r.ruleLabel}</td>
                          <td>{side(r.followed)}</td>
                          <td>{side(r.broken)}</td>
                          <td className="num">
                            {r.deltaUsd !== null ? (
                              <MaskedPnl>
                                <span className={r.deltaUsd > 0 ? 'pnl-positive' : r.deltaUsd < 0 ? 'pnl-negative' : undefined}>
                                  {r.deltaUsd > 0 ? '+' : ''}
                                  {f.currency(r.deltaUsd, cur)}
                                </span>
                              </MaskedPnl>
                            ) : (
                              <span className="subtle">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
