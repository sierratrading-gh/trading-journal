import { InfoTip } from './InfoTip';

/** A labelled metric cell for `.stat-grid` (shared by the calendar day view and reports). */
export function Stat({
  label,
  value,
  node,
  info,
}: {
  label: string;
  value?: string;
  node?: JSX.Element;
  /** i18n key of a tooltip body shown next to the label; omitted ⇒ no tooltip. */
  info?: string;
}): JSX.Element {
  return (
    <div className="stat">
      <span className="label">
        {label}
        {info && <InfoTip k={info} label={label} />}
      </span>
      <span className="value">{node ?? value}</span>
    </div>
  );
}
