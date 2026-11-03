import { OutboxService } from './outbox.service';
import { PublishEventParams } from './interfaces';
import { PoolClient } from 'pg';
import { OutboxEventRepository } from '../database';

describe('OutboxService', () => {
  let service: OutboxService;
  let repo: { insert: jest.Mock };
  const client = { sentinel: 'tx-client' } as unknown as PoolClient;

  beforeEach(() => {
    repo = { insert: jest.fn() };
    service = new OutboxService(repo as unknown as OutboxEventRepository);
  });

  describe('publishEvent', () => {
    it('should insert the event inside the caller transaction and return the generated id', async () => {
      const eventId = '550e8400-e29b-41d4-a716-446655440000';
      repo.insert.mockResolvedValue(eventId);

      const params: PublishEventParams = {
        aggregateType: 'profile',
        aggregateId: 'agg-123',
        eventType: 'user.profile.changed',
        topic: 'user.profile.changed',
        payload: { userId: 'user-1', action: 'created' },
      };

      const result = await service.publishEvent(client, params);

      expect(result).toBe(eventId);
      expect(repo.insert).toHaveBeenCalledWith(client, params);
    });

    it('should propagate database errors', async () => {
      repo.insert.mockRejectedValue(new Error('connection lost'));

      await expect(
        service.publishEvent(client, {
          aggregateType: 'cv_document',
          aggregateId: 'cv-1',
          eventType: 'cv.uploaded',
          topic: 'cv.uploaded',
          payload: { fileId: 'f-1' },
        }),
      ).rejects.toThrow('connection lost');
    });
  });
});
