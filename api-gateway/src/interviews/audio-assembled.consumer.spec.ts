import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { AudioAssembledConsumer } from './audio-assembled.consumer';
import { IdempotentConsumerService } from '../kafka';
import { PG_POOL } from './pg.provider';

// Mock kafkajs to prevent real connections
jest.mock('kafkajs', () => {
  const mockConsumer = {
    connect: jest.fn().mockResolvedValue(undefined),
    subscribe: jest.fn().mockResolvedValue(undefined),
    run: jest.fn().mockResolvedValue(undefined),
    disconnect: jest.fn().mockResolvedValue(undefined),
  };
  return {
    Kafka: jest.fn().mockImplementation(() => ({
      consumer: jest.fn().mockReturnValue(mockConsumer),
    })),
  };
});

describe('AudioAssembledConsumer', () => {
  let consumer: AudioAssembledConsumer;
  let mockPool: { query: jest.Mock };
  let mockIdempotentService: {
    isAlreadyProcessed: jest.Mock;
    markAsProcessed: jest.Mock;
  };

  beforeEach(async () => {
    mockPool = {
      query: jest.fn(),
    };

    mockIdempotentService = {
      isAlreadyProcessed: jest.fn().mockResolvedValue(false),
      markAsProcessed: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AudioAssembledConsumer,
        { provide: PG_POOL, useValue: mockPool },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue('localhost:9092'),
          },
        },
        {
          provide: IdempotentConsumerService,
          useValue: mockIdempotentService,
        },
      ],
    }).compile();

    consumer = module.get<AudioAssembledConsumer>(AudioAssembledConsumer);
  });

  describe('handleMessage (via private method access)', () => {
    const createPayload = (value: object | null, key?: string) => ({
      topic: 'audio.assembled',
      partition: 0,
      message: {
        key: key ? Buffer.from(key) : null,
        value: value ? Buffer.from(JSON.stringify(value)) : null,
        timestamp: '1234567890',
        attributes: 0,
        offset: '0',
        size: 0,
        headers: {},
      },
      heartbeat: jest.fn(),
      pause: jest.fn(),
    });

    it('should skip empty messages', async () => {
      const payload = createPayload(null);
      await (consumer as any).handleMessage(payload);
      expect(mockPool.query).not.toHaveBeenCalled();
    });

    const QA_UUID = '326dff9b-1c2d-4e5f-8a9b-0c1d2e3f4a5b';

    it('should skip duplicate events (idempotent check)', async () => {
      mockIdempotentService.isAlreadyProcessed.mockResolvedValueOnce(true);

      const event = {
        event_id: 'evt-123',
        sessionId: 'session-1',
        questionId: QA_UUID,
        minioPath: 's3://bucket/audio/file.wav',
        durationMs: 5000,
      };

      const payload = createPayload(event);
      await (consumer as any).handleMessage(payload);

      expect(mockIdempotentService.isAlreadyProcessed).toHaveBeenCalledWith(
        'evt-123',
      );
      expect(mockPool.query).not.toHaveBeenCalled();
    });

    it('should accept snake_case payloads from the AI Service', async () => {
      mockPool.query.mockResolvedValue({
        rowCount: 1,
        rows: [{ id: QA_UUID, with_audio: 0, decided: 0 }],
      });

      const event = {
        event_id: 'evt-snake',
        session_id: 'session-1',
        question_id: QA_UUID,
        minio_path: `s3://bucket/users/u1/audio/session-1/${QA_UUID}.wav`,
        duration_ms: 8000,
      };

      const payload = createPayload(event);
      await (consumer as any).handleMessage(payload);

      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE interview_qa'),
        [event.minio_path, event.session_id, event.question_id],
      );
      expect(mockIdempotentService.markAsProcessed).toHaveBeenCalledWith(
        'evt-snake',
        'audio.assembled',
      );
    });

    it('should update interview_qa with audio path on valid event', async () => {
      mockPool.query.mockResolvedValue({
        rowCount: 1,
        rows: [{ id: QA_UUID, with_audio: 0, decided: 0 }],
      });

      const event = {
        event_id: 'evt-456',
        sessionId: 'session-1',
        questionId: QA_UUID,
        minioPath: `s3://bucket/users/u1/audio/session-1/${QA_UUID}.wav`,
        durationMs: 8000,
      };

      const payload = createPayload(event);
      await (consumer as any).handleMessage(payload);

      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE interview_qa'),
        [event.minioPath, event.sessionId, event.questionId],
      );
      expect(mockIdempotentService.markAsProcessed).toHaveBeenCalledWith(
        'evt-456',
        'audio.assembled',
      );
    });

    it('should fallback to question_index update for numeric questionId', async () => {
      // questionId is not a UUID, so only the question_index query runs for match
      mockPool.query.mockResolvedValue({
        rowCount: 1,
        rows: [{ id: QA_UUID, with_audio: 0, decided: 0 }],
      });

      const event = {
        event_id: 'evt-789',
        sessionId: 'session-2',
        questionId: '3', // numeric string = question_index
        minioPath: 's3://bucket/audio/answer.wav',
        durationMs: 12000,
      };

      const payload = createPayload(event);
      await (consumer as any).handleMessage(payload);

      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('question_index'),
        [event.minioPath, event.sessionId, 3],
      );
      expect(mockIdempotentService.markAsProcessed).toHaveBeenCalledWith(
        'evt-789',
        'audio.assembled',
      );
    });

    it('should write back offline_transcript when richer than live text', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: QA_UUID }] }) // path update
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{ answer_text: 'làm việc nhỏ' }],
        }) // live fetch
        .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // write-back
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{ with_audio: 1, decided: 1 }],
        }); // ready check

      const event = {
        event_id: 'evt-offline',
        sessionId: 'session-1',
        questionId: QA_UUID,
        minioPath: `s3://bucket/users/u1/audio/session-1/${QA_UUID}.wav`,
        offline_transcript: 'làm việc nhóm và làm việc một mình',
      };

      await (consumer as any).handleMessage(createPayload(event));

      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("transcript_source', 'offline'"),
        expect.arrayContaining([
          'làm việc nhóm và làm việc một mình',
          'làm việc nhỏ',
          QA_UUID,
        ]),
      );
    });

    it('should skip non-UUID, non-numeric questionId after unanswered fallback misses', async () => {
      mockPool.query.mockResolvedValueOnce({ rowCount: 0 });

      const event = {
        event_id: 'evt-poison',
        sessionId: 'session-3',
        questionId: 'q-1', // synthetic legacy label — no index match
        minioPath: 's3://bucket/audio/poison.wav',
        durationMs: 1000,
      };

      const payload = createPayload(event);
      await expect(
        (consumer as any).handleMessage(payload),
      ).resolves.toBeUndefined();

      expect(mockPool.query).toHaveBeenCalledTimes(1);
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('answer_audio_path IS NULL'),
        [event.minioPath, event.sessionId],
      );
      // Still marked processed so the message is never re-delivered
      expect(mockIdempotentService.markAsProcessed).toHaveBeenCalledWith(
        'evt-poison',
        'audio.assembled',
      );
    });

    it('should not throw when a UUID questionId matches no rows', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rowCount: 0 })
        .mockResolvedValueOnce({ rowCount: 0 });

      const event = {
        event_id: 'evt-nomatch',
        sessionId: 'session-4',
        questionId: QA_UUID,
        minioPath: 's3://bucket/audio/orphan.wav',
        durationMs: 2000,
      };

      const payload = createPayload(event);
      await expect(
        (consumer as any).handleMessage(payload),
      ).resolves.toBeUndefined();

      expect(mockPool.query).toHaveBeenCalledTimes(2);
      expect(mockIdempotentService.markAsProcessed).toHaveBeenCalledWith(
        'evt-nomatch',
        'audio.assembled',
      );
    });

    it('should map hr-q-N to workflow question_index N (1-based real questions)', async () => {
      mockPool.query.mockResolvedValue({
        rowCount: 1,
        rows: [{ id: 'qa-hr-1', with_audio: 0, decided: 0 }],
      });

      const event = {
        event_id: 'evt-hr-q',
        sessionId: 'session-hr',
        questionId: 'hr-q-1',
        minioPath: 's3://bucket/audio/hr-q1.wav',
        durationMs: 8000,
      };

      const payload = createPayload(event);
      await (consumer as any).handleMessage(payload);

      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('question_index'),
        [event.minioPath, event.sessionId, 1],
      );
      expect(mockIdempotentService.markAsProcessed).toHaveBeenCalledWith(
        'evt-hr-q',
        'audio.assembled',
      );
    });

    it('should attach to earliest unanswered QA when index match misses', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rowCount: 0 })
        .mockResolvedValue({
          rowCount: 1,
          rows: [{ id: 'qa-fallback', with_audio: 0, decided: 0 }],
        });

      const event = {
        event_id: 'evt-fallback',
        sessionId: 'session-pause',
        questionId: '1',
        minioPath: 's3://bucket/audio/pause.wav',
        durationMs: 3000,
      };

      const payload = createPayload(event);
      await (consumer as any).handleMessage(payload);

      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('answer_audio_path IS NULL'),
        [event.minioPath, event.sessionId],
      );
      expect(mockIdempotentService.markAsProcessed).toHaveBeenCalledWith(
        'evt-fallback',
        'audio.assembled',
      );
    });

    it('should swallow non-transient DB errors (e.g. invalid uuid syntax)', async () => {
      const pgDataError = Object.assign(
        new Error('invalid input syntax for type uuid: "q-1"'),
        { code: '22P02' },
      );
      mockPool.query.mockRejectedValueOnce(pgDataError);

      const event = {
        event_id: 'evt-dataerr',
        sessionId: 'session-5',
        questionId: QA_UUID,
        minioPath: 's3://bucket/audio/file.wav',
      };

      const payload = createPayload(event);
      await expect(
        (consumer as any).handleMessage(payload),
      ).resolves.toBeUndefined();
    });

    it('should rethrow transient errors so KafkaJS retries', async () => {
      const connError = Object.assign(new Error('connection refused'), {
        code: 'ECONNREFUSED',
      });
      mockPool.query.mockRejectedValueOnce(connError);

      const event = {
        event_id: 'evt-transient',
        sessionId: 'session-6',
        questionId: QA_UUID,
        minioPath: 's3://bucket/audio/file.wav',
      };

      const payload = createPayload(event);
      await expect((consumer as any).handleMessage(payload)).rejects.toThrow(
        'connection refused',
      );
      expect(mockIdempotentService.markAsProcessed).not.toHaveBeenCalled();
    });

    it('should skip events missing required fields', async () => {
      const event = {
        event_id: 'evt-bad',
        sessionId: 'session-1',
        // missing questionId and minioPath
      };

      const payload = createPayload(event);
      await (consumer as any).handleMessage(payload);

      expect(mockPool.query).not.toHaveBeenCalled();
      expect(mockIdempotentService.markAsProcessed).not.toHaveBeenCalled();
    });

    it('should use message key as event_id fallback', async () => {
      mockPool.query.mockResolvedValue({
        rowCount: 1,
        rows: [{ id: QA_UUID, with_audio: 0, decided: 0 }],
      });

      const event = {
        // no event_id field
        sessionId: 'session-1',
        questionId: QA_UUID,
        minioPath: 's3://bucket/audio/file.wav',
        durationMs: 5000,
      };

      const payload = createPayload(event, 'msg-key-123');
      await (consumer as any).handleMessage(payload);

      expect(mockIdempotentService.isAlreadyProcessed).toHaveBeenCalledWith(
        'msg-key-123',
      );
      expect(mockIdempotentService.markAsProcessed).toHaveBeenCalledWith(
        'msg-key-123',
        'audio.assembled',
      );
    });
  });
});
