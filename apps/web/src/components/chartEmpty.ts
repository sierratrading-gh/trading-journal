/**
 * Why a trade chart has no bars to draw, in the trader's words. Shared by the trade
 * detail view and the close wizard's inline expansion so the two never explain the same
 * missing-market-data state differently.
 */
export function chartEmptyMessage(status: string, t: (k: string) => string): string {
  switch (status) {
    case 'failed':
      return t('detail.chart.failed');
    case 'gap':
    case 'ready':
      return t('detail.chart.gap');
    case 'pending':
      return t('detail.chart.pending');
    case 'missing':
      return t('detail.chart.missing');
    default:
      return t('detail.chart.noData');
  }
}
