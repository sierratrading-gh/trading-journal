import { useTranslation } from 'react-i18next';
import { cx } from '../utils/cx';
import styles from './Pagination.module.css';

interface Props {
  /** 1-based current page. */
  page: number;
  /** Total number of pages (always ≥ 1). */
  pageCount: number;
  pageSize: number;
  /** Total item count across all pages (for the "X–Y of Z" readout). */
  total: number;
  /** Selectable page sizes, e.g. [25, 50, 100, …]. */
  pageSizes: number[];
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}

/**
 * Table pager: a rows-per-page picker on the left and first/prev/next/last controls
 * on the right with an "X–Y of Z" readout. Page math lives in the parent (it owns the
 * slice + URL state); this is presentational.
 */
export function Pagination({
  page,
  pageCount,
  pageSize,
  total,
  pageSizes,
  onPage,
  onPageSize,
}: Props): JSX.Element {
  const { t } = useTranslation();
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = Math.min(total, page * pageSize);

  return (
    <div className="pagination">
      <label className={styles.paginationSize}>
        <span className="subtle">{t('pagination.rowsPerPage')}</span>
        <select
          className="input"
          value={pageSize}
          onChange={(e) => onPageSize(Number(e.target.value))}
          aria-label={t('pagination.rowsPerPage')}
        >
          {pageSizes.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      <div className="spacer" style={{ flex: 1 }} />
      <span className={cx('subtle', styles.paginationRange)}>{t('pagination.range', { start, end, total })}</span>
      <div className={styles.paginationNav}>
        <button className="btn btn-sm" disabled={page <= 1} onClick={() => onPage(1)} aria-label={t('pagination.first')}>
          «
        </button>
        <button className="btn btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label={t('pagination.prev')}>
          ‹
        </button>
        <span className={cx('subtle', styles.paginationPage)}>{t('pagination.page', { page, pages: pageCount })}</span>
        <button
          className="btn btn-sm"
          disabled={page >= pageCount}
          onClick={() => onPage(page + 1)}
          aria-label={t('pagination.next')}
        >
          ›
        </button>
        <button
          className="btn btn-sm"
          disabled={page >= pageCount}
          onClick={() => onPage(pageCount)}
          aria-label={t('pagination.last')}
        >
          »
        </button>
      </div>
    </div>
  );
}
