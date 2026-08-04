import { Fragment, type ReactNode } from 'react';

/**
 * Lightweight, safe Markdown subset for HR expected answers:
 * - **bold** / __bold__
 * - unordered lists (- / *)
 * - line breaks within paragraphs
 *
 * No HTML passthrough — text is rendered as React text nodes only.
 */

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const re = /(\*\*|__)(.+?)\1/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) {
      parts.push(text.slice(last, match.index));
    }
    parts.push(
      <strong key={`${keyPrefix}-b-${idx++}`} className="font-semibold">
        {match[2]}
      </strong>,
    );
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts.length > 0 ? parts : [text];
}

const LIST_RE = /^\s*[-*]\s+/;

export function SimpleMarkdown({
  text,
  className = 'text-sm leading-relaxed text-foreground/90',
}: {
  text: string;
  className?: string;
}) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) return null;

  const lines = normalized.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    if (LIST_RE.test(line)) {
      const items: ReactNode[] = [];
      let itemKey = 0;
      while (i < lines.length && LIST_RE.test(lines[i])) {
        const content = lines[i].replace(LIST_RE, '');
        items.push(
          <li key={`li-${blockKey}-${itemKey++}`}>
            {renderInline(content, `li-${blockKey}-${itemKey}`)}
          </li>,
        );
        i += 1;
      }
      blocks.push(
        <ul
          key={`ul-${blockKey++}`}
          className="my-1.5 list-disc space-y-0.5 pl-5"
        >
          {items}
        </ul>,
      );
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !LIST_RE.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p key={`p-${blockKey++}`} className="my-1">
        {paraLines.map((paraLine, lineIdx) => (
          <Fragment key={`pl-${blockKey}-${lineIdx}`}>
            {lineIdx > 0 ? <br /> : null}
            {renderInline(paraLine, `p-${blockKey}-${lineIdx}`)}
          </Fragment>
        ))}
      </p>,
    );
  }

  if (blocks.length === 0) return null;

  return <div className={className}>{blocks}</div>;
}
