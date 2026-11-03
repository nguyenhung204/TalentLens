import {
  buildQuestionsSnapshot,
  DEFAULT_INVITE_TTL_MS,
  isInviteExpired,
  resolveInviteExpiry,
  SCOPED_SESSION_TTL_SECONDS,
} from './invite-expiry';

describe('invite-expiry (domain)', () => {
  const NOW = Date.parse('2026-11-03T10:00:00.000Z');

  it('SCOPED_SESSION_TTL_SECONDS is two hours', () => {
    expect(SCOPED_SESSION_TTL_SECONDS).toBe(2 * 60 * 60);
  });

  describe('resolveInviteExpiry', () => {
    it('defaults to now + 7 days when nothing is requested and the campaign never expires', () => {
      expect(resolveInviteExpiry(null, undefined, NOW)).toBe(
        new Date(NOW + DEFAULT_INVITE_TTL_MS).toISOString(),
      );
      expect(DEFAULT_INVITE_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
    });

    it('uses the requested expiry when it is before the campaign expiry', () => {
      const requested = new Date(NOW + 3_600_000).toISOString();
      const campaign = new Date(NOW + 86_400_000);
      expect(resolveInviteExpiry(campaign, requested, NOW)).toBe(requested);
    });

    it('caps at the campaign expiry when the requested expiry is later', () => {
      const requested = new Date(NOW + 86_400_000).toISOString();
      const campaign = new Date(NOW + 3_600_000);
      expect(resolveInviteExpiry(campaign, requested, NOW)).toBe(
        campaign.toISOString(),
      );
    });

    it('caps the 7-day default at the campaign expiry and accepts a string campaign expiry', () => {
      const campaign = new Date(NOW + 3_600_000).toISOString();
      expect(resolveInviteExpiry(campaign, undefined, NOW)).toBe(campaign);
    });

    it('keeps the requested expiry when it equals the campaign expiry (strict <)', () => {
      const same = new Date(NOW + 3_600_000);
      expect(resolveInviteExpiry(same, same.toISOString(), NOW)).toBe(
        same.toISOString(),
      );
    });
  });

  describe('isInviteExpired', () => {
    it('is inclusive at the expiry instant', () => {
      expect(isInviteExpired(new Date(NOW), NOW)).toBe(true);
      expect(isInviteExpired(new Date(NOW + 1), NOW)).toBe(false);
      expect(isInviteExpired(new Date(NOW - 1).toISOString(), NOW)).toBe(true);
    });
  });

  describe('buildQuestionsSnapshot', () => {
    it('fills expected_answer with "" and sort_order with the index when null', () => {
      expect(
        buildQuestionsSnapshot([
          {
            question_text: 'A',
            expected_answer: null,
            language: 'en',
            source: 'hr',
            sort_order: null,
            question_bank_item_id: null,
          },
          {
            question_text: 'B',
            expected_answer: 'b',
            language: 'vi',
            source: 'bank',
            sort_order: 7,
            question_bank_item_id: 'qb-1',
          },
        ]),
      ).toEqual([
        {
          question_text: 'A',
          expected_answer: '',
          language: 'en',
          source: 'hr',
          sort_order: 0,
          question_bank_item_id: null,
        },
        {
          question_text: 'B',
          expected_answer: 'b',
          language: 'vi',
          source: 'bank',
          sort_order: 7,
          question_bank_item_id: 'qb-1',
        },
      ]);
    });

    it('returns an empty snapshot for no questions', () => {
      expect(buildQuestionsSnapshot([])).toEqual([]);
    });
  });
});
