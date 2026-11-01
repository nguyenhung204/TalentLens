import { describe, expect, it } from 'vitest';
import { statusBadgeVariant, statusLabel, statusLabelKey } from '@/features/campaigns/status';

describe('campaign status helpers', () => {
  it('maps known statuses to i18n keys (case-insensitive)', () => {
    expect(statusLabelKey('draft')).toBe('status.draft');
    expect(statusLabelKey('IN_PROGRESS')).toBe('status.in_progress');
    expect(statusLabelKey('whatever')).toBeNull();
  });

  it('falls back to a readable raw string for unknown statuses', () => {
    const t = (k: string) => `T:${k}`;
    expect(statusLabel(t, 'published')).toBe('T:status.published');
    expect(statusLabel(t, 'some_new_state')).toBe('some new state');
  });

  it('picks badge variants', () => {
    expect(statusBadgeVariant('published')).toBe('success');
    expect(statusBadgeVariant('invited')).toBe('warning');
    expect(statusBadgeVariant('expired')).toBe('destructive');
    expect(statusBadgeVariant('draft')).toBe('neutral');
  });
});
