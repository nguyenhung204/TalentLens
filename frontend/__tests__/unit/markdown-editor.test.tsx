import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import React from 'react';

// Characterization test for MarkdownEditor: markdown -> editor DOM hydration,
// toolbar -> onChange(markdown) round trip, external value sync, disabled state.

import { MarkdownEditor } from '@/components/markdown-editor';

// jsdom has no layout; ProseMirror scrolls the selection into view on toolbar actions.
const emptyRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
const zeroRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
Range.prototype.getClientRects = emptyRects;
Range.prototype.getBoundingClientRect = zeroRect;
Element.prototype.getClientRects = emptyRects;

const SAMPLE = [
  '# Title',
  '## Sub',
  '### Third',
  'Plain **bold** and *ital* and ~~gone~~ and `code` & <tag>',
  '- one',
  '- two with **b**',
  '1. first',
  '2. second',
  '> quoted',
  '---',
  '```',
  'let a = 1 < 2;',
  '```',
].join('\n');

function editorHtml(container: HTMLElement): string {
  return container.querySelector('.tiptap')!.innerHTML;
}

afterEach(() => cleanup());

describe('MarkdownEditor', () => {
  it('hydrates markdown into rich DOM (snapshot) and renders the toolbar', async () => {
    const { container } = render(<MarkdownEditor value={SAMPLE} onChange={() => {}} />);
    await waitFor(() => expect(container.querySelector('.tiptap')).not.toBeNull());
    expect(editorHtml(container)).toMatchSnapshot();
    expect(
      screen.getAllByRole('button').map((b) => b.getAttribute('aria-label')),
    ).toEqual([
      'Heading 1',
      'Heading 2',
      'Heading 3',
      'Bold',
      'Italic',
      'Strikethrough',
      'Bullet list',
      'Numbered list',
      'Inline code',
      'Code block',
      'Blockquote',
      'Horizontal rule',
    ]);
  });

  it('empty value renders one empty paragraph and applies placeholder / minHeight', async () => {
    const { container } = render(
      <MarkdownEditor value="" onChange={() => {}} placeholder="Type here" minHeight="6rem" className="extra" />,
    );
    await waitFor(() => expect(container.querySelector('.tiptap')).not.toBeNull());
    expect(editorHtml(container)).toMatchSnapshot();
    expect(container.querySelector('.tiptap')!.getAttribute('data-placeholder')).toBe('Type here');
    expect(container.firstElementChild!.className).toContain('extra');
    expect(container.querySelector('style')!.textContent).toContain('min-height: 6rem');
  });

  it('toolbar actions emit markdown through onChange', async () => {
    const onChange = vi.fn();
    const { container } = render(<MarkdownEditor value={'hello'} onChange={onChange} />);
    await waitFor(() => expect(container.querySelector('.tiptap')).not.toBeNull());
    fireEvent.mouseDown(screen.getByLabelText('Heading 2'));
    const emitted = () => onChange.mock.calls.map((c) => c[0] as string);
    await waitFor(() => expect(emitted()).toContain('## hello'));
    fireEvent.mouseDown(screen.getByLabelText('Bullet list'));
    await waitFor(() => expect(emitted()[emitted().length - 1]).toMatch(/^- /));
    expect(emitted()[emitted().length - 1]).toMatchSnapshot();
  });

  it('external value changes replace the content without emitting onChange', async () => {
    const onChange = vi.fn();
    const { container, rerender } = render(<MarkdownEditor value="first" onChange={onChange} />);
    await waitFor(() => expect(container.querySelector('.tiptap')).not.toBeNull());
    await act(async () => {
      rerender(<MarkdownEditor value={'## Second\n- x'} onChange={onChange} />);
    });
    await waitFor(() => expect(editorHtml(container)).toContain('<h2>Second</h2>'));
    expect(onChange.mock.calls.map((c) => c[0] as string).some((v) => v.includes('Second'))).toBe(false);
    expect(editorHtml(container)).toMatchSnapshot();
  });

  it('disabled dims the wrapper and makes the editor non-editable', async () => {
    const { container, rerender } = render(<MarkdownEditor value="x" onChange={() => {}} disabled />);
    await waitFor(() => expect(container.querySelector('.tiptap')).not.toBeNull());
    expect(container.firstElementChild!.className).toContain('opacity-60');
    expect(container.querySelector('.tiptap')!.getAttribute('contenteditable')).toBe('false');
    await act(async () => {
      rerender(<MarkdownEditor value="x" onChange={() => {}} />);
    });
    await waitFor(() =>
      expect(container.querySelector('.tiptap')!.getAttribute('contenteditable')).toBe('true'),
    );
  });
});
