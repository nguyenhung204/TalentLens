import { GoneException } from '@nestjs/common';

export type CampaignExpiration = Date | string | null | undefined;

export function isCampaignExpired(expiresAt: CampaignExpiration): boolean {
  if (!expiresAt) return false;
  return new Date(expiresAt).getTime() <= Date.now();
}

export function assertCampaignNotExpired(expiresAt: CampaignExpiration): void {
  if (isCampaignExpired(expiresAt)) {
    throw new GoneException('Campaign has expired');
  }
}
