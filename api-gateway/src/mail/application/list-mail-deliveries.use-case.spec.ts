import { NotFoundException } from '@nestjs/common';
import { ListMailDeliveriesUseCase } from './list-mail-deliveries.use-case';

describe('ListMailDeliveriesUseCase', () => {
  it('list maps the query onto the repository filter', async () => {
    const repo = { listForUser: jest.fn().mockResolvedValue(['row']) };
    const useCase = new ListMailDeliveriesUseCase(repo as never);
    await expect(
      useCase.list({
        userId: 'u',
        query: { status: 'SENT', campaign_id: 'c', candidate: 'al' },
      }),
    ).resolves.toEqual(['row']);
    expect(repo.listForUser).toHaveBeenCalledWith('u', {
      status: 'SENT',
      campaignId: 'c',
      candidate: 'al',
    });
  });

  it('get: 404 message for an unknown delivery', async () => {
    const repo = { findByIdForUser: jest.fn().mockResolvedValue(null) };
    const useCase = new ListMailDeliveriesUseCase(repo as never);
    await expect(useCase.get({ userId: 'u', deliveryId: 'd' })).rejects.toThrow(
      new NotFoundException('Mail delivery not found'),
    );
    expect(repo.findByIdForUser).toHaveBeenCalledWith('u', 'd');
  });
});
