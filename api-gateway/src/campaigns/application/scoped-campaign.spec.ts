import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { assertOrgMember, requireScopedCampaign } from './scoped-campaign';

describe('scoped-campaign helpers', () => {
  it('requireScopedCampaign -> 404 "Campaign not found"', async () => {
    const repo = { findScoped: jest.fn().mockResolvedValue(null) };
    await expect(requireScopedCampaign(repo, 'u', 'c')).rejects.toThrow(
      new NotFoundException('Campaign not found'),
    );
    expect(repo.findScoped).toHaveBeenCalledWith('u', 'c');
  });

  it('requireScopedCampaign returns the row', async () => {
    const row = { id: 'c' };
    const repo = { findScoped: jest.fn().mockResolvedValue(row) };
    await expect(requireScopedCampaign(repo, 'u', 'c')).resolves.toBe(row);
  });

  it('assertOrgMember -> 403 "Organization access denied"', async () => {
    const repo = { isOrgMember: jest.fn().mockResolvedValue(false) };
    await expect(assertOrgMember(repo, 'u', 'o')).rejects.toThrow(
      new ForbiddenException('Organization access denied'),
    );
    expect(repo.isOrgMember).toHaveBeenCalledWith('u', 'o');
  });

  it('assertOrgMember resolves for a member', async () => {
    const repo = { isOrgMember: jest.fn().mockResolvedValue(true) };
    await expect(assertOrgMember(repo, 'u', 'o')).resolves.toBeUndefined();
  });
});
