import { GoneException } from '@nestjs/common';
import {
  assertCampaignNotExpired,
  isCampaignExpired,
} from './campaign-expiration';

describe('campaign expiration', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-09T10:00:00.000Z'));
  });

  afterEach(() => jest.useRealTimers());

  it('treats the exact expiration instant as expired', () => {
    expect(isCampaignExpired('2026-09-09T10:00:00.000Z')).toBe(true);
    expect(() => assertCampaignNotExpired('2026-09-09T10:00:00.000Z')).toThrow(
      GoneException,
    );
  });

  it('allows campaigns without an expiration or with a future expiration', () => {
    expect(isCampaignExpired(null)).toBe(false);
    expect(isCampaignExpired('2026-09-09T10:00:00.001Z')).toBe(false);
  });
});
