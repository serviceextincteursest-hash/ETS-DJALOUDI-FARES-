import React from 'react';
import { splitSpacedNumberSegments } from '../lib/bidi';

interface BidiTextProps {
  text: string | null | undefined;
  fallback?: string;
  multiline?: boolean;
  className?: string;
  dir?: 'auto' | 'ltr' | 'rtl';
}

function renderIsolatedLine(line: string, lineKey: string): React.ReactNode {
  if (!line) return '';

  const segments = splitSpacedNumberSegments(line);
  if (segments.length === 1 && !segments[0].isNumberSequence) {
    return line;
  }

  return segments.map((seg, idx) =>
    seg.isNumberSequence ? (
      <bdi key={`${lineKey}-n-${idx}`} dir="ltr" className="bidi-ltr-isolate">
        {seg.text}
      </bdi>
    ) : (
      <React.Fragment key={`${lineKey}-t-${idx}`}>{seg.text}</React.Fragment>
    )
  );
}

/**
 * Renders saved mixed Arabic/French/numeric text with full Unicode Bidirectional
 * Algorithm isolation (`<bdi>`, `unicode-bidi: plaintext` / `isolate`) without
 * altering the underlying stored string or injecting invisible directional chars.
 */
export const BidiText: React.FC<BidiTextProps> = ({
  text,
  fallback = '—',
  multiline = false,
  className = '',
  dir = 'auto',
}) => {
  const raw = typeof text === 'string' && text.length > 0 ? text : fallback;

  if (multiline) {
    const lines = raw.split(/\r?\n/);
    return (
      <span
        dir={dir}
        className={`bidi-plaintext block whitespace-pre-wrap break-words ${className}`.trim()}
      >
        {lines.map((line, idx) => (
          <React.Fragment key={`ln-${idx}`}>
            {idx > 0 && '\n'}
            {renderIsolatedLine(line, `ln-${idx}`)}
          </React.Fragment>
        ))}
      </span>
    );
  }

  return (
    <bdi dir={dir} className={`bidi-isolate ${className}`.trim()}>
      {renderIsolatedLine(raw, 'inline')}
    </bdi>
  );
};
