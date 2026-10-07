import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MarkdownPreview } from '@/components/markdown-preview';

describe('MarkdownPreview', () => {
  it('renders headings, bold, and list items cleanly without raw markers', () => {
    const jdText = `
# Backend Developer

**Experience:** 1+ year

## Job Description
- Designing and developing APIs
- Writing clean code

1. First step
2. Second step
`;

    const { container } = render(<MarkdownPreview content={jdText} />);

    // Check headings
    const h1 = container.querySelector('h1');
    expect(h1).not.toBeNull();
    expect(h1?.textContent).toBe('Backend Developer');

    const h2 = container.querySelector('h2');
    expect(h2).not.toBeNull();
    expect(h2?.textContent).toBe('Job Description');

    // Check bold
    const strong = container.querySelector('strong');
    expect(strong).not.toBeNull();
    expect(strong?.textContent).toBe('Experience:');

    // Check unordered list
    const ul = container.querySelector('ul');
    expect(ul).not.toBeNull();
    const lis = container.querySelectorAll('ul > li');
    expect(lis.length).toBe(2);
    expect(lis[0].textContent).toContain('Designing and developing APIs');

    // Check ordered list
    const ol = container.querySelector('ol');
    expect(ol).not.toBeNull();
    const olItems = container.querySelectorAll('ol > li');
    expect(olItems.length).toBe(2);
    expect(olItems[0].textContent).toBe('First step');

    // Ensure raw markdown syntax is parsed away
    expect(container.textContent).not.toContain('# Backend');
    expect(container.textContent).not.toContain('**Experience:**');
  });

  it('renders tables and blockquotes correctly', () => {
    const tableMd = `
> Important note

| Skill | Level |
|---|---|
| Go | Senior |
| TypeScript | Mid |
`;
    const { container } = render(<MarkdownPreview content={tableMd} />);

    expect(container.querySelector('blockquote')).not.toBeNull();
    expect(container.querySelector('table')).not.toBeNull();
    expect(container.querySelectorAll('th').length).toBe(2);
    expect(container.querySelectorAll('td').length).toBe(4);
  });

  it('renders empty fallback when content is empty or whitespace', () => {
    const { container, rerender } = render(
      <MarkdownPreview content="" emptyFallback="Chưa có dữ liệu" />,
    );
    expect(screen.getByText('Chưa có dữ liệu')).toBeInTheDocument();

    rerender(<MarkdownPreview content="   " emptyFallback="Chưa có dữ liệu" />);
    expect(screen.getByText('Chưa có dữ liệu')).toBeInTheDocument();
  });

  it('returns null when empty and no fallback provided', () => {
    const { container } = render(<MarkdownPreview content="   " />);
    expect(container.firstChild).toBeNull();
  });
});
