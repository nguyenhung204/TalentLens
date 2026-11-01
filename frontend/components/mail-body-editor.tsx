'use client';

/**
 * MailBodyEditor — rich-text editor for interview invitation emails.
 *
 * Requirements:
 *  - Text is left-aligned by default, matching the sent email layout (alignment\n *    is editor-only: the output is plain text rendered by the gateway layout).
 *  - "Cái link gửi vào buổi interview luôn luôn phải ở trong mail và hiển thị dưới dạng nút bấm, không phải link raw":
 *    {{interview_url}} is rendered as a stylized button inside the editor.
 *  - Output emits standard plain text containing {{interview_url}} for backend compatibility.
 */

import { useEditor, EditorContent, Node, Extension, mergeAttributes } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import { useEffect, useRef } from 'react';
import {
  TextB,
  TextItalic,
  TextUnderline,
  TextStrikethrough,
  ListBullets,
  ListNumbers,
  TextAlignLeft,
  TextAlignCenter,
  TextAlignRight,
  LinkSimple,
} from '@phosphor-icons/react';
import { escapeHtml, normalizeBreaks } from '@/lib/mail-render';
import { useI18n } from '@/lib/i18n';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    textAlignCustom: {
      setTextAlign: (alignment: 'left' | 'center' | 'right') => ReturnType;
    };
  }
}

const CustomTextAlign = Extension.create({
  name: 'textAlignCustom',
  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'heading'],
        attributes: {
          textAlign: {
            default: 'left',
            parseHTML: (element) => element.style.textAlign || 'left',
            renderHTML: (attributes) => ({
              style: `text-align: ${attributes.textAlign || 'left'}`,
            }),
          },
        },
      },
    ];
  },
  addCommands() {
    return {
      setTextAlign:
        (alignment: 'left' | 'center' | 'right') =>
        ({ commands }) => {
          return commands.updateAttributes('paragraph', { textAlign: alignment });
        },
    };
  },
});

// ── Interview-URL chip (rendered as a sleek button inside editor) ─────────────

export const CHIP_TEXT = '{{interview_url}}';
const CHIP_HTML = '<span data-interview-url="true"></span>';

const InterviewUrlChip = Node.create({
  name: 'interviewUrlChip',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  parseHTML() {
    return [{ tag: 'span[data-interview-url]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-interview-url': 'true',
        class:
          'interview-url-chip my-2 inline-flex items-center justify-center gap-1.5 rounded-lg px-6 py-2.5 text-[13px] font-semibold text-white shadow-sm transition',
        style:
          'background-color: #0d9488; font-family: inherit; vertical-align: middle; cursor: default; user-select: none;',
        contenteditable: 'false',
      }),
      // Tiptap renders this outside React, so read the active UI language.
      typeof document !== 'undefined' && document.documentElement.lang === 'en'
        ? '🔗 Button: Join interview'
        : '🔗 Nút: Tham gia phỏng vấn',
    ];
  },

  addKeyboardShortcuts() {
    return {
      Backspace: () => {
        const { selection } = this.editor.state;
        const node = this.editor.state.doc.nodeAt(selection.from - 1);
        return node?.type.name === 'interviewUrlChip';
      },
      Delete: () => {
        const { selection } = this.editor.state;
        const node = this.editor.state.doc.nodeAt(selection.from);
        return node?.type.name === 'interviewUrlChip';
      },
    };
  },
});

// ── Plain text ↔ HTML helpers ─────────────────────────────────────────────────

export function plainToHtml(plain: string): string {
  const normalized = normalizeBreaks(plain).trim();
  if (!normalized) return '<p style="text-align: left"></p>';

  const withChip = normalized.replaceAll(CHIP_TEXT, CHIP_HTML);

  return withChip
    .split(/\n\n+/)
    .map((para) => {
      const lineHtml = para
        .split('\n')
        .map((line) => {
          const escaped = escapeHtml(line);
          // Restore chip marker after escaping
          return escaped.replaceAll(
            '&lt;span data-interview-url=&quot;true&quot;&gt;&lt;/span&gt;',
            CHIP_HTML,
          );
        })
        .join('<br>');
      return `<p style="text-align: left">${lineHtml}</p>`;
    })
    .join('');
}

export function htmlToPlain(html: string): string {
  if (typeof window === 'undefined') return html;
  const div = document.createElement('div');

  const withPlaceholder = html.replaceAll(
    /<span[^>]*data-interview-url[^>]*>.*?<\/span>/gi,
    CHIP_TEXT,
  );

  div.innerHTML = withPlaceholder
    .replaceAll(/<br\s*\/?>/gi, '\n')
    .replaceAll(/<\/p>/gi, '\n\n')
    .replaceAll(/<\/li>/gi, '\n');

  return (div.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
}

function htmlHasChip(html: string): boolean {
  return html.includes('data-interview-url') || html.includes(CHIP_TEXT);
}

// ── Component ─────────────────────────────────────────────────────────────────

interface Props {
  value: string;
  onChange: (plain: string) => void;
  disabled?: boolean;
  minHeight?: string;
  /**
   * When true, the outer design template already features a CTA button.
   * If false, the editor ensures the button chip is present.
   */
  designHasCtaButton?: boolean;
}

export function MailBodyEditor({
  value,
  onChange,
  disabled = false,
  minHeight = '18rem',
  designHasCtaButton = false,
}: Props) {
  const { t } = useI18n();
  function appendChip(ed: ReturnType<typeof useEditor>) {
    if (!ed) return;
    if (htmlHasChip(ed.getHTML())) return; // Avoid duplicate chip in editor
    ed.chain()
      .focus('end')
      .insertContent('<p style="text-align: left"></p>')
      .insertContent({ type: 'interviewUrlChip' })
      .run();
  }

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ codeBlock: false, code: false }),
      Underline,
      CustomTextAlign,
      InterviewUrlChip,
    ],
    content: plainToHtml(value),
    editable: !disabled,
    editorProps: {
      attributes: {
        class: 'mail-body-editor-content outline-none',
      },
    },
    onUpdate({ editor: ed }) {
      onChange(htmlToPlain(ed.getHTML()));
    },
    onCreate({ editor: ed }) {
      // Auto-inject chip if missing and design does not have its own CTA
      if (!designHasCtaButton && !htmlHasChip(ed.getHTML())) {
        setTimeout(() => appendChip(ed), 0);
      }
    },
  });

  const prevValue = useRef(value);
  useEffect(() => {
    if (!editor) return;
    const current = htmlToPlain(editor.getHTML());
    if (value !== current && value !== prevValue.current) {
      editor.commands.setContent(plainToHtml(value), { emitUpdate: false });
      if (!designHasCtaButton && !htmlHasChip(editor.getHTML())) {
        setTimeout(() => appendChip(editor), 0);
      }
    }
    prevValue.current = value;
  }, [value, editor, designHasCtaButton]);

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  if (!editor) return null;

  const btn = (active: boolean) =>
    `inline-flex items-center justify-center rounded p-1.5 text-[13px] transition ${
      active
        ? 'bg-accent text-white'
        : 'text-muted hover:bg-surface-raised hover:text-foreground'
    }`;
  const sep = <span className="mx-0.5 h-4 w-px bg-border" aria-hidden />;

  return (
    <div
      className={`overflow-hidden rounded-lg border border-border bg-surface ${
        disabled ? 'opacity-60' : ''
      }`}
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-0.5 border-b border-border bg-surface-raised px-2.5 py-1.5">
        {/* Alignment */}
        <button
          type="button"
          className={btn(editor.isActive({ textAlign: 'center' }))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().setTextAlign('center').run();
          }}
          title={t('mailEditor.alignCenter')}
          aria-label="Align center"
        >
          <TextAlignCenter size={15} />
        </button>
        <button
          type="button"
          className={btn(editor.isActive({ textAlign: 'left' }))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().setTextAlign('left').run();
          }}
          title={t('mailEditor.alignLeft')}
          aria-label="Align left"
        >
          <TextAlignLeft size={15} />
        </button>
        <button
          type="button"
          className={btn(editor.isActive({ textAlign: 'right' }))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().setTextAlign('right').run();
          }}
          title={t('mailEditor.alignRight')}
          aria-label="Align right"
        >
          <TextAlignRight size={15} />
        </button>

        {sep}

        {/* Inline formatting */}
        <button
          type="button"
          className={btn(editor.isActive('bold'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleBold().run();
          }}
          title={t('mailEditor.bold')}
          aria-label="Bold"
        >
          <TextB size={15} weight="bold" />
        </button>
        <button
          type="button"
          className={btn(editor.isActive('italic'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleItalic().run();
          }}
          title={t('mailEditor.italic')}
          aria-label="Italic"
        >
          <TextItalic size={15} />
        </button>
        <button
          type="button"
          className={btn(editor.isActive('underline'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleUnderline().run();
          }}
          title={t('mailEditor.underline')}
          aria-label="Underline"
        >
          <TextUnderline size={15} />
        </button>
        <button
          type="button"
          className={btn(editor.isActive('strike'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleStrike().run();
          }}
          title={t('mailEditor.strike')}
          aria-label="Strikethrough"
        >
          <TextStrikethrough size={15} />
        </button>

        {sep}

        {/* Lists */}
        <button
          type="button"
          className={btn(editor.isActive('bulletList'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleBulletList().run();
          }}
          title={t('mailEditor.bulletList')}
          aria-label="Bullet list"
        >
          <ListBullets size={15} />
        </button>
        <button
          type="button"
          className={btn(editor.isActive('orderedList'))}
          onMouseDown={(e) => {
            e.preventDefault();
            editor.chain().focus().toggleOrderedList().run();
          }}
          title={t('mailEditor.orderedList')}
          aria-label="Numbered list"
        >
          <ListNumbers size={15} />
        </button>

        {/* CTA Button quick-insert */}
        <div className="ml-auto">
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded bg-teal-50 px-2 py-1 text-[11px] font-medium text-teal-700 hover:bg-teal-100 dark:bg-teal-950/40 dark:text-teal-300 transition"
            onMouseDown={(e) => {
              e.preventDefault();
              appendChip(editor);
            }}
            title={t('mailEditor.insertCta')}
          >
            <LinkSimple size={13} weight="bold" />
            <span>{t('mailEditor.ctaButton')}</span>
          </button>
        </div>
      </div>

      {/* Editor area */}
      <EditorContent
        editor={editor}
        className="mail-editor-wrap px-5 py-4 text-[14px] leading-relaxed"
        style={{ minHeight }}
      />

      {/* Scoped styles: left-aligned like the sent email */}
      <style>{`
        .mail-editor-wrap .tiptap {
          outline: none;
          min-height: ${minHeight};
          word-break: break-word;
          text-align: left;
        }
        .mail-editor-wrap .tiptap p {
          margin: 0 0 0.8em;
          line-height: 1.6;
        }
        .mail-editor-wrap .tiptap p:last-child {
          margin-bottom: 0;
        }
        .mail-editor-wrap .tiptap ul,
        .mail-editor-wrap .tiptap ol {
          display: inline-block;
          text-align: left;
          padding-left: 1.5em;
          margin: 0 auto 0.8em;
        }
        .mail-editor-wrap .tiptap li {
          margin: 0.2em 0;
        }
        .interview-url-chip {
          user-select: none;
          cursor: default;
          display: inline-block;
        }
      `}</style>
    </div>
  );
}
