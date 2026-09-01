import { OutboxService } from './outbox.service';
import { PublishEventParams } from './interfaces';
import { PoolClient } from 'pg';

describe('OutboxService', () => {
  let service: OutboxService;
  let mockClient: jest.Mocked<PoolClient>;

  beforeEach(() => {
    service = new OutboxService();
    mockClient = {
      query: jest.fn(),
    } as unknown as jest.Mocked<PoolClient>;
  });

  describe('publishEvent', () => {
    it('should insert an event into outbox_events and return the generated id', async () => {
      const eventId = '550e8400-e29b-41d4-a716-446655440000';
      mockClient.query.mockResolvedValue({
        rows: [{ id: eventId }],
        rowCount: 1,
        command: 'INSERT',
        oid: 0,
        fields: [],
      } as never);

      const params: PublishEventParams = {
        aggregateType: 'profile',
        aggregateId: 'agg-123',
        eventType: 'user.profile.changed',
        topic: 'user.profile.changed',
        payload: { userId: 'user-1', action: 'created' },
      };

      const result = await service.publishEvent(mockClient, params);

      expect(result).toBe(eventId);
      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO outbox_events'),
        [
          'profile',
          'agg-123',
          'user.profile.changed',
          'user.profile.changed',
          JSON.stringify({ userId: 'user-1', action: 'created' }),
        ],
      );
    });

    it('should pass arbitrary payloads as JSON strings', async () => {
      mockClient.query.mockResolvedValue({
        rows: [{ id: 'event-id' }],
        rowCount: 1,
        command: 'INSERT',
        oid: 0,
        fields: [],
      } as never);

      const complexPayload = {
        nested: { data: [1, 2, 3] },
        timestamp: '2024-01-01T00:00:00Z',
      };

      await service.publishEvent(mockClient, {
        aggregateType: 'session',
        aggregateId: 'session-456',
        eventType: 'session.created',
        topic: 'session.created',
        payload: complexPayload,
      });

      const callArgs = mockClient.query.mock.calls[0][1] as string[];
      expect(callArgs[4]).toBe(JSON.stringify(complexPayload));
    });

    it('should propagate database errors', async () => {
      (mockClient.query as jest.Mock).mockRejectedValue(
        new Error('connection lost'),
      );

      await expect(
        service.publishEvent(mockClient, {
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
