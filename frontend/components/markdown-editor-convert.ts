/**
 * Markdown <-> HTML conversion used by MarkdownEditor to hydrate Tiptap from a
 * markdown string and to emit markdown back on every edit.
 */

// ── markdown ↔ HTML helpers ───────────────────────────────────────────────────

/**
 * Very lightweight markdown → HTML for the initial load.
 * Full round-trip fidelity is not required — Tiptap's built-in keyboard
 * shortcuts handle live authoring; this is only used to hydrate the editor
 * with an existing markdown string.
 */
export function markdownToHtml(md: string): string {
  if (!md.trim()) return '<p></p>';

  const lines = md.split('\n');
  const result: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Headings
    const h3 = line.match(/^###\s+(.*)/);
    if (h3) { result.push(`<h3>${escapeHtml(h3[1])}</h3>`); i++; continue; }
    const h2 = line.match(/^##\s+(.*)/);
    if (h2) { result.push(`<h2>${escapeHtml(h2[1])}</h2>`); i++; continue; }
    const h1 = line.match(/^#\s+(.*)/);
    if (h1) { result.push(`<h1>${escapeHtml(h1[1])}</h1>`); i++; continue; }

    // Blockquote
    if (line.startsWith('> ')) {
      result.push(`<blockquote><p>${escapeHtml(line.slice(2))}</p></blockquote>`);
      i++; continue;
    }

    // HR
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      result.push('<hr>');
      i++; continue;
    }

    // Fenced code block
    if (line.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing ```
      result.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Unordered list item
    const ul = line.match(/^[-*+]\s+(.*)/);
    if (ul) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
        const m = lines[i].match(/^[-*+]\s+(.*)/);
        items.push(`<li><p>${inlineMarkdown(m![1])}</p></li>`);
        i++;
      }
      result.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list item
    const ol = line.match(/^\d+\.\s+(.*)/);
    if (ol) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        const m = lines[i].match(/^\d+\.\s+(.*)/);
        items.push(`<li><p>${inlineMarkdown(m![1])}</p></li>`);
        i++;
      }
      result.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Blank line → paragraph break (skip)
    if (!line.trim()) { i++; continue; }

    // Paragraph
    result.push(`<p>${inlineMarkdown(line)}</p>`);
    i++;
  }

  return result.join('') || '<p></p>';
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function inlineMarkdown(s: string): string {
  return escapeHtml(s)
    // bold
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__(.+?)__/g, '<strong>$1</strong>')
    // italic
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/_(.+?)_/g, '<em>$1</em>')
    // strikethrough
    .replace(/~~(.+?)~~/g, '<s>$1</s>')
    // inline code
    .replace(/`(.+?)`/g, '<code>$1</code>');
}

/** HTML → plain markdown-like text (best-effort round-trip). */
export function htmlToMarkdown(html: string): string {
  if (typeof window === 'undefined') return html;
  const div = document.createElement('div');
  div.innerHTML = html;
  return nodeToMarkdown(div).trim();
}

function nodeToMarkdown(node: Node, ctx: { listDepth?: number; ordered?: boolean; index?: number } = {}): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';

  const el = node as Element;
  const tag = el.tagName?.toLowerCase() ?? '';
  const children = Array.from(el.childNodes);

  const inner = () => children.map((c) => nodeToMarkdown(c, ctx)).join('');

  switch (tag) {
    case 'h1': return `# ${inner()}\n\n`;
    case 'h2': return `## ${inner()}\n\n`;
    case 'h3': return `### ${inner()}\n\n`;
    case 'h4': return `#### ${inner()}\n\n`;
    case 'strong':
    case 'b':   return `**${inner()}**`;
    case 'em':
    case 'i':   return `*${inner()}*`;
    case 's':   return `~~${inner()}~~`;
    case 'code': return el.closest('pre') ? inner() : `\`${inner()}\``;
    case 'pre': {
      const code = el.querySelector('code');
      return `\`\`\`\n${code?.textContent ?? inner()}\n\`\`\`\n\n`;
    }
    case 'blockquote': return children.map((c) => `> ${nodeToMarkdown(c, ctx).replace(/\n/g, '\n> ')}`).join('').replace(/> \n/g, '\n') + '\n';
    case 'hr': return '---\n\n';
    case 'br': return '\n';
    case 'p':  return `${inner()}\n\n`;
    case 'ul': {
      return children
        .filter((c) => (c as Element).tagName?.toLowerCase() === 'li')
        .map((li) => {
          const liInner = Array.from(li.childNodes).map((c) => nodeToMarkdown(c, ctx)).join('').replace(/\n+$/, '');
          return `- ${liInner}\n`;
        })
        .join('') + '\n';
    }
    case 'ol': {
      return children
        .filter((c) => (c as Element).tagName?.toLowerCase() === 'li')
        .map((li, idx) => {
          const liInner = Array.from(li.childNodes).map((c) => nodeToMarkdown(c, ctx)).join('').replace(/\n+$/, '');
          return `${idx + 1}. ${liInner}\n`;
        })
        .join('') + '\n';
    }
    case 'li': return inner();
    case 'div':
    case 'section':
    case 'article':
    case 'body': return children.map((c) => nodeToMarkdown(c, ctx)).join('');
    default:    return inner();
  }
}
