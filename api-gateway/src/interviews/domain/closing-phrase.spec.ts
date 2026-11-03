import { readFileSync } from 'fs';
import { join } from 'path';
import { SESSION_CLOSING_TEXT } from './closing-phrase';

const ROOT = join(__dirname, '../../../..');

describe('SESSION_CLOSING_TEXT', () => {
  it.each(['vi', 'en'] as const)('%s promises no timeline', (lang) => {
    const text = SESSION_CLOSING_TEXT[lang].toLowerCase();
    for (const banned of ['soon', 'sớm', 'technical', 'kỹ thuật']) {
      expect(text).not.toContain(banned);
    }
  });

  it('states the next step in both languages', () => {
    expect(SESSION_CLOSING_TEXT.vi).toContain('bước tiếp theo');
    expect(SESSION_CLOSING_TEXT.en).toContain('next step');
  });

  it('matches the workflow closingSpoken lines', () => {
    const go = readFileSync(
      join(ROOT, 'workflow-service/internal/workflow/route_policy.go'),
      'utf8',
    );
    const body = go.slice(go.indexOf('func closingSpoken'));
    expect(body).toContain(`"${SESSION_CLOSING_TEXT.vi}"`);
    expect(body).toContain(`"${SESSION_CLOSING_TEXT.en}"`);
  });
});
