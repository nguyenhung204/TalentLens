import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(__dirname, '..', '..', 'lib', 'i18n');
const raw = (locale: string) => readFileSync(join(dir, `${locale}.json`), 'utf8');

/** Top-level keys in file order (JSON.parse would silently drop duplicates). */
function keysOf(text: string): string[] {
  return Array.from(text.matchAll(/^ {2}"([^"]+)":/gm), (m) => m[1]);
}

const NEW_KEYS = [
  'hrViews.bulk.listChanged',
  'adminConsole.users.lastRoleDisabled',
  'adminConsole.error.NO_ROLES',
  'adminConsole.chart.legendTotal',
  'adminConsole.chart.legendNow',
  'adminConsole.users.lockedDeferred',
  'adminConsole.users.rolesSavedDeferred',
  'adminConsole.analytics.completionPerDay',
];

describe('i18n keys of the backlog-hardening job', () => {
  const vi = JSON.parse(raw('vi')) as Record<string, string>;
  const en = JSON.parse(raw('en')) as Record<string, string>;

  it('AC4.10: both files are valid JSON with the same keys', () => {
    expect(Object.keys(vi).sort()).toEqual(Object.keys(en).sort());
  });

  it('AC4.10: every new or changed key exists in vi and en', () => {
    for (const key of NEW_KEYS) {
      expect(vi[key], `vi ${key}`).toBeTruthy();
      expect(en[key], `en ${key}`).toBeTruthy();
    }
  });

  it('AC4.10: no duplicate key beyond the one that was already there', () => {
    for (const locale of ['vi', 'en']) {
      const seen = new Set<string>();
      const dups = keysOf(raw(locale)).filter((k) => (seen.has(k) ? true : (seen.add(k), false)));
      expect(dups, locale).toEqual(['campaigns.expectedAnswerCampaign']);
    }
  });

  it('AC4.1: the deferred toasts say 2 hours and no longer say 15', () => {
    for (const key of ['adminConsole.users.lockedDeferred', 'adminConsole.users.rolesSavedDeferred']) {
      expect(vi[key]).toContain('2 giờ');
      expect(en[key]).toContain('2 hours');
      expect(vi[key]).not.toContain('15');
      expect(en[key]).not.toContain('15');
    }
  });
});
