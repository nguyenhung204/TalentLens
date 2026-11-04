import {
  acceptsCvImport,
  isDraftEditable,
  isPublishable,
  isQuestionEditable,
  totalPages,
} from './campaign-rules';

describe('campaign-rules', () => {
  it('only drafts are editable / publishable', () => {
    expect(isDraftEditable('draft')).toBe(true);
    expect(isDraftEditable('published')).toBe(false);
    expect(isPublishable('draft')).toBe(true);
    expect(isPublishable('closed')).toBe(false);
  });

  it('questions and CV import are allowed for draft or published only', () => {
    for (const status of ['draft', 'published']) {
      expect(isQuestionEditable(status)).toBe(true);
      expect(acceptsCvImport(status)).toBe(true);
    }
    for (const status of ['closed', 'archived', '']) {
      expect(isQuestionEditable(status)).toBe(false);
      expect(acceptsCvImport(status)).toBe(false);
    }
  });

  it('totalPages rounds up', () => {
    expect(totalPages(25, 10)).toBe(3);
    expect(totalPages(0, 10)).toBe(0);
    expect(totalPages(10, 10)).toBe(1);
  });
});
