import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SimpleMarkdown } from '@/lib/simple-markdown';

describe('SimpleMarkdown', () => {
  it('renders bold and list items without raw markers', () => {
    render(
      <SimpleMarkdown
        text={'**Sample answer:**\n- **Situation:** Led a migration\n- **Task:** Cut latency'}
      />,
    );
    expect(screen.getByText('Sample answer:')).toBeInTheDocument();
    expect(screen.getByText('Situation:')).toBeInTheDocument();
    expect(screen.getByText(/Led a migration/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('**Sample');
    expect(document.querySelectorAll('strong').length).toBeGreaterThanOrEqual(2);
    expect(document.querySelectorAll('li').length).toBe(2);
  });

  it('preserves line breaks in paragraphs', () => {
    const { container } = render(
      <SimpleMarkdown text={'Line one\nLine two'} />,
    );
    expect(container.querySelectorAll('br').length).toBe(1);
  });

  it('returns null for empty text', () => {
    const { container } = render(<SimpleMarkdown text="   " />);
    expect(container.firstChild).toBeNull();
  });
});
