import { forwardRef, useEffect, useState } from 'react';
import TextareaAutosize, { type TextareaAutosizeProps } from 'react-textarea-autosize';

export type AutoTextareaProps = Omit<TextareaAutosizeProps, 'minRows' | 'maxRows'> & {
  /** Resting height, in rows. The field grows with its content up to 3x this. */
  rows?: number;
  /** Override the growth cap (defaults to `rows * 3`). */
  maxRows?: number;
};

/**
 * Textarea that grows with its content: it rests at `rows` and expands up to
 * 3x that height, then scrolls. Drop-in replacement for `<textarea>`.
 */
export const AutoTextarea = forwardRef<HTMLTextAreaElement, AutoTextareaProps>(function AutoTextarea(
  { rows = 3, maxRows, ...rest },
  ref,
) {
  // The library measures on layout, which can happen before the field has its
  // final width (e.g. inside a flex row) and then overestimates the height.
  // One re-render after the first paint makes it measure against real layout.
  const [, remeasure] = useState(false);
  useEffect(() => remeasure(true), []);

  return <TextareaAutosize ref={ref} minRows={rows} maxRows={maxRows ?? rows * 3} {...rest} />;
});
