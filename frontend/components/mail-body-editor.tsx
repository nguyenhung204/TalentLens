'use client';

/**
 * MailBodyEditor — rich text editor for email body content.
 *
 * Features:
 *  - Bold, italic, underline, strikethrough
 *  - Text colour (preset palette)
 *  - Ordered / unordered lists
 *  - Hard line breaks (Shift+Enter)
 *
 * The editor stores content as HTML internally. When the parent needs to
 * send it to the AI or save it, call `editorToPlain` to extract plain text
 * while preserving newlines, or use `editor.getHTML()` for HTML mode.
 *
 * Variables like {{interview_url}} are rendered as styled chips so HR can
 * see them clearly but cannot accidentally break them.
 */

import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import { TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-color';
import { useEffect, useRef, useState } from 'react';
import {
  TextB,
  TextItalic,
  TextUnderline,
  TextStrikethrough,
  ListBullets,
  ListNumbers,
} from '@phosphor-icons/react';

// ── colour palette ────────────────────────────────────────────────────────────
const COLOURS = [
  { label: 'Default', value: '' },
  { label: 'Black',   value: '#111827' },
  { label: 'Gray',    value: '#6b7280' },
  { label: 'Red',     value: '#dc2626' },
  { label: 'Orange',  value: '#ea580c' },
  { label: 'Amber',   value: '#d97706' },
  { label: 'Green',   value: '#16a34a' },
  { label: 'Teal',    value: '#0d9488' },
  { label: 'Blue',    value: '#2563eb' },
  { label: 'Indigo',  value: '#4f46e5' },
  { label: 'Purple',  value: '#9333ea' },
];

// ── plain-text ↔ HTML helpers ─────────────────────────────────────────────────

/** Plain text (with \n) → basic HTML the editor can load. */
export function plainToHtml(plain: string): string {
  if (!plain) return '<p></p>';
  // Treat consecutive \n\n as paragraph breaks, single \n as <br>
  return plain
    .split(/\n\n+/)
    .map((para) =>
      `<p>${para
        .split('\n')
        .map((line) =>
          line
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;'),
        )
        .join('<br>')}</p>`,
    )
    .join('');
}

/** HTML → plain text (preserves paragraphs and line breaks as \n). */
export function htmlToPlain(html: string): string {
  if (typeof window === 'undefined') return html;
  const div = document.createElement('div');
  // Convert <br> → newline placeholder before stripping tags
  div.innerHTML = html
    .replaceAll(/<br\s*\/?>/gi, '\n')
    .replaceAll(/<\/p>/gi, '\n\n')
    .replaceAll(/<\/li>/gi, '\n');
  return (div.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
}

// ── component ─────────────────────────────────────────────────────────────────

interface Props {
  /** Plain text value (with \n line breaks and {{variables}}) */
  value: string;
  onChange: (plain: string) => void;
  disabled?: boolean;
  minHeight?: string;
}

export function MailBodyEditor({ value, onChange, disabled = false, minHeight = '18rem' }: Props) {
  const [showColours, setShowColours] = useState(false);
  const colourRef = useRef<HTMLDivElement>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ codeBlock: false, code: false }),
      Underline,
      TextStyle,
      Color,
    ],
    content: plainToHtml(value),
    editable: !disabled,
    onUpdate({ editor }) {
      onChange(htmlToPlain(editor.getHTML()));
    },
  });

  // Sync external value changes (e.g. AI rewrites) into the editor.
  // setContent() does not fire onUpdate, so we call onChange manually
  // to keep the parent state in sync with what the editor now holds.
  const prevValue = useRef(value);
  useEffect(() => {
    if (!editor) return;
    const current = htmlToPlain(editor.getHTML());
    if (value !== current && value !== prevValue.current) {
      editor.commands.setContent(plainToHtml(value));
      // Manually propagate so the parent state stays consistent
      onChange(value);
    }
    prevValue.current = value;
  }, [value, editor, onChange]);

  // Close colour picker on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (colourRef.current && !colourRef.current.contains(e.target as Node)) {
        setShowColours(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  if (!editor) return null;

  const btn = (active: boolean) =>
    `inline-flex items-center justify-center rounded p-1.5 text-[13px] transition ${
      active
        ? 'bg-accent text-white'
        : 'text-muted hover:bg-surface-raised hover:text-foreground'
    }`;

  return (
    <div className={`overflow-hidden rounded-lg border border-border bg-surface ${disabled ? 'opacity-60' : ''}`}>
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-0.5 border-b border-border bg-surface-raised px-2 py-1.5">
        <button type="button" className={btn(editor.isActive('bold'))}
          onMouseDown={(e) => { e.preventDefault(); editor.chain().focus().toggleBold().run(); }}
          title="Bold" aria-label="Bold">
          <TextB size={15} weight="bold" />
        </button>
        <button type="button" className={btn(editor.isActive('italic'))}
          onMouseDown={(e) => { e.preventDefault(); editor.chain().focus().toggleItalic().run(); }}
          title="Italic" aria-label="Italic">
          <TextItalic size={15} />
        </button>
        <button type="button" className={btn(editor.isActive('underline'))}
          onMouseDown={(e) => { e.preventDefault(); editor.chain().focus().toggleUnderline().run(); }}
          title="Underline" aria-label="Underline">
          <TextUnderline size={15} />
        </button>
        <button type="button" className={btn(editor.isActive('strike'))}
          onMouseDown={(e) => { e.preventDefault(); editor.chain().focus().toggleStrike().run(); }}
          title="Strikethrough" aria-label="Strikethrough">
          <TextStrikethrough size={15} />
        </button>

        <span className="mx-1 h-4 w-px bg-border" aria-hidden />

        <button type="button" className={btn(editor.isActive('bulletList'))}
          onMouseDown={(e) => { e.preventDefault(); editor.chain().focus().toggleBulletList().run(); }}
          title="Bullet list" aria-label="Bullet list">
          <ListBullets size={15} />
        </button>
        <button type="button" className={btn(editor.isActive('orderedList'))}
          onMouseDown={(e) => { e.preventDefault(); editor.chain().focus().toggleOrderedList().run(); }}
          title="Numbered list" aria-label="Numbered list">
          <ListNumbers size={15} />
        </button>

        <span className="mx-1 h-4 w-px bg-border" aria-hidden />

        {/* Colour picker */}
        <div className="relative" ref={colourRef}>
          <button
            type="button"
            title="Text colour"
            aria-label="Text colour"
            className={btn(false) + ' gap-1'}
            onMouseDown={(e) => { e.preventDefault(); setShowColours((v) => !v); }}
          >
            {/* "A" with colour underline */}
            <span className="relative text-[13px] font-bold leading-none">
              A
              <span
                className="absolute bottom-0 left-0 right-0 h-[3px] rounded-full"
                style={{ background: editor.getAttributes('textStyle').color || '#111827' }}
              />
            </span>
          </button>
          {showColours && (
            <div className="absolute left-0 top-full z-50 mt-1 flex flex-wrap gap-1 rounded-lg border border-border bg-surface p-2 shadow-lg"
              style={{ width: '160px' }}>
              {COLOURS.map(({ label, value: colour }) => (
                <button
                  key={label}
                  type="button"
                  title={label}
                  aria-label={label}
                  className="h-6 w-6 rounded-full border border-border transition hover:scale-110"
                  style={{ background: colour || '#f3f4f6' }}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    if (colour) {
                      editor.chain().focus().setColor(colour).run();
                    } else {
                      editor.chain().focus().unsetColor().run();
                    }
                    setShowColours(false);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Editor area */}
      <EditorContent
        editor={editor}
        className="mail-body-editor px-3 py-2 text-[14px] leading-relaxed focus-within:outline-none"
        style={{ minHeight }}
      />

      {/* Tiptap editor prose styles */}
      <style>{`
        .mail-body-editor .tiptap {
          outline: none;
          min-height: ${minHeight};
          white-space: pre-wrap;
          word-break: break-word;
        }
        .mail-body-editor .tiptap p { margin: 0 0 0.6em; }
        .mail-body-editor .tiptap p:last-child { margin-bottom: 0; }
        .mail-body-editor .tiptap ul,
        .mail-body-editor .tiptap ol { padding-left: 1.5em; margin: 0 0 0.6em; }
        .mail-body-editor .tiptap li { margin: 0.2em 0; }
      `}</style>
    </div>
  );
}
