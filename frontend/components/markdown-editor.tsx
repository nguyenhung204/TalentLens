'use client';

/**
 * MarkdownEditor — WYSIWYG rich-text editor backed by Tiptap.
 *
 * Designed as a drop-in replacement for plain <textarea> wherever markdown
 * content is authored (JD, expected answers, …).
 *
 * Features:
 *  - Headings H1–H3
 *  - Bold, italic, strikethrough
 *  - Unordered / ordered lists
 *  - Inline code & code blocks
 *  - Blockquote
 *  - Horizontal rule
 *  - All standard Tiptap markdown keyboard shortcuts (**, *, ``, ##, -, 1., >, ---)
 *
 * Interop:
 *  - `value`    plain-text / markdown string from the parent
 *  - `onChange` fires with plain markdown text after every edit
 *
 * The editor stores content as HTML internally and converts on the way in/out
 * so the rest of the application (which already stores markdown strings) does
 * not need to change.
 */

import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useEffect, useRef } from 'react';
import {
  TextB,
  TextItalic,
  TextStrikethrough,
  ListBullets,
  ListNumbers,
  Code,
  CodeBlock,
  Quotes,
  Minus,
  TextHOne,
  TextHTwo,
  TextHThree,
} from '@phosphor-icons/react';

// ── markdown ↔ HTML helpers ───────────────────────────────────────────────────

/**
 * Very lightweight markdown → HTML for the initial load.
 * Full round-trip fidelity is not required — Tiptap's built-in keyboard
 * shortcuts handle live authoring; this is only used to hydrate the editor
 * with an existing markdown string.
 */
function markdownToHtml(md: string): string {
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
function htmlToMarkdown(html: string): string {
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

// ── component ─────────────────────────────────────────────────────────────────

export interface MarkdownEditorProps {
  /** Current markdown value */
  value: string;
  onChange: (markdown: string) => void;
  placeholder?: string;
  disabled?: boolean;
  /** Minimum editor height (CSS value, e.g. '8rem') */
  minHeight?: string;
  /** Extra class applied to the outer wrapper */
  className?: string;
}

export function MarkdownEditor({
  value,
  onChange,
  placeholder,
  disabled = false,
  minHeight = '10rem',
  className = '',
}: MarkdownEditorProps) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
    ],
    content: markdownToHtml(value),
    editable: !disabled,
    editorProps: {
      attributes: {
        class: 'prose-editor outline-none',
        ...(placeholder ? { 'data-placeholder': placeholder } : {}),
      },
    },
    onUpdate({ editor }) {
      onChange(htmlToMarkdown(editor.getHTML()));
    },
  });

  // Sync external value changes (e.g. AI rewrites) without losing cursor.
  const prevValue = useRef(value);
  useEffect(() => {
    if (!editor) return;
    const current = htmlToMarkdown(editor.getHTML());
    if (value !== current && value !== prevValue.current) {
      editor.commands.setContent(markdownToHtml(value), { emitUpdate: false });
    }
    prevValue.current = value;
  }, [value, editor]);

  // Sync disabled state
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  if (!editor) return null;

  const toolbarBtn = (active: boolean) =>
    `inline-flex items-center justify-center rounded p-1.5 transition-colors ${
      active
        ? 'bg-accent text-white'
        : 'text-muted hover:bg-surface-raised hover:text-foreground'
    }`;

  const sep = <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />;

  return (
    <div
      className={`overflow-hidden rounded-lg border border-border bg-surface ${
        disabled ? 'opacity-60' : ''
      } ${className}`}
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-0.5 border-b border-border bg-surface-raised px-2 py-1.5">
        {/* Headings */}
        <button
          type="button"
          title="Heading 1"
          aria-label="Heading 1"
          className={toolbarBtn(editor.isActive('heading', { level: 1 }))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleHeading({ level: 1 }).run();
          }}
        >
          <TextHOne size={15} weight="bold" />
        </button>
        <button
          type="button"
          title="Heading 2"
          aria-label="Heading 2"
          className={toolbarBtn(editor.isActive('heading', { level: 2 }))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleHeading({ level: 2 }).run();
          }}
        >
          <TextHTwo size={15} weight="bold" />
        </button>
        <button
          type="button"
          title="Heading 3"
          aria-label="Heading 3"
          className={toolbarBtn(editor.isActive('heading', { level: 3 }))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleHeading({ level: 3 }).run();
          }}
        >
          <TextHThree size={15} weight="bold" />
        </button>

        {sep}

        {/* Inline formatting */}
        <button
          type="button"
          title="Bold"
          aria-label="Bold"
          className={toolbarBtn(editor.isActive('bold'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleBold().run();
          }}
        >
          <TextB size={15} weight="bold" />
        </button>
        <button
          type="button"
          title="Italic"
          aria-label="Italic"
          className={toolbarBtn(editor.isActive('italic'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleItalic().run();
          }}
        >
          <TextItalic size={15} />
        </button>
        <button
          type="button"
          title="Strikethrough"
          aria-label="Strikethrough"
          className={toolbarBtn(editor.isActive('strike'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleStrike().run();
          }}
        >
          <TextStrikethrough size={15} />
        </button>

        {sep}

        {/* Lists */}
        <button
          type="button"
          title="Bullet list"
          aria-label="Bullet list"
          className={toolbarBtn(editor.isActive('bulletList'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleBulletList().run();
          }}
        >
          <ListBullets size={15} />
        </button>
        <button
          type="button"
          title="Numbered list"
          aria-label="Numbered list"
          className={toolbarBtn(editor.isActive('orderedList'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleOrderedList().run();
          }}
        >
          <ListNumbers size={15} />
        </button>

        {sep}

        {/* Code */}
        <button
          type="button"
          title="Inline code"
          aria-label="Inline code"
          className={toolbarBtn(editor.isActive('code'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleCode().run();
          }}
        >
          <Code size={15} />
        </button>
        <button
          type="button"
          title="Code block"
          aria-label="Code block"
          className={toolbarBtn(editor.isActive('codeBlock'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleCodeBlock().run();
          }}
        >
          <CodeBlock size={15} />
        </button>

        {sep}

        {/* Block elements */}
        <button
          type="button"
          title="Blockquote"
          aria-label="Blockquote"
          className={toolbarBtn(editor.isActive('blockquote'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleBlockquote().run();
          }}
        >
          <Quotes size={15} />
        </button>
        <button
          type="button"
          title="Horizontal rule"
          aria-label="Horizontal rule"
          className={toolbarBtn(false)}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().setHorizontalRule().run();
          }}
        >
          <Minus size={15} />
        </button>
      </div>

      {/* Editor area */}
      <EditorContent
        editor={editor}
        className="md-editor-content px-3 py-2.5 text-sm leading-relaxed focus-within:outline-none"
        style={{ minHeight }}
      />

      {/* Prose styles scoped to this editor */}
      <style>{`
        .md-editor-content .tiptap {
          outline: none;
          min-height: ${minHeight};
          word-break: break-word;
        }
        .md-editor-content .tiptap p { margin: 0 0 0.5em; }
        .md-editor-content .tiptap p:last-child { margin-bottom: 0; }
        .md-editor-content .tiptap h1 { font-size: 1.25em; font-weight: 700; margin: 0.75em 0 0.4em; }
        .md-editor-content .tiptap h2 { font-size: 1.1em;  font-weight: 600; margin: 0.65em 0 0.35em; }
        .md-editor-content .tiptap h3 { font-size: 1em;    font-weight: 600; margin: 0.6em 0 0.3em; }
        .md-editor-content .tiptap h1:first-child,
        .md-editor-content .tiptap h2:first-child,
        .md-editor-content .tiptap h3:first-child { margin-top: 0; }
        .md-editor-content .tiptap ul,
        .md-editor-content .tiptap ol { padding-left: 1.4em; margin: 0 0 0.5em; }
        .md-editor-content .tiptap li { margin: 0.15em 0; }
        .md-editor-content .tiptap li p { margin: 0; }
        .md-editor-content .tiptap code {
          background: var(--color-surface-raised, #f3f4f6);
          border-radius: 3px;
          padding: 0.1em 0.35em;
          font-size: 0.88em;
          font-family: ui-monospace, monospace;
        }
        .md-editor-content .tiptap pre {
          background: var(--color-surface-raised, #f3f4f6);
          border-radius: 6px;
          padding: 0.75em 1em;
          margin: 0 0 0.5em;
          overflow-x: auto;
        }
        .md-editor-content .tiptap pre code {
          background: none;
          padding: 0;
          font-size: 0.85em;
        }
        .md-editor-content .tiptap blockquote {
          border-left: 3px solid var(--color-border, #e5e7eb);
          padding-left: 0.75em;
          margin: 0 0 0.5em;
          color: var(--color-muted, #6b7280);
        }
        .md-editor-content .tiptap hr {
          border: none;
          border-top: 1px solid var(--color-border, #e5e7eb);
          margin: 0.75em 0;
        }
        /* Placeholder */
        .md-editor-content .tiptap p.is-editor-empty:first-child::before {
          content: attr(data-placeholder);
          float: left;
          color: var(--color-muted, #9ca3af);
          pointer-events: none;
          height: 0;
        }
      `}</style>
    </div>
  );
}
