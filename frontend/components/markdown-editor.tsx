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
import { htmlToMarkdown, markdownToHtml } from './markdown-editor-convert';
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
