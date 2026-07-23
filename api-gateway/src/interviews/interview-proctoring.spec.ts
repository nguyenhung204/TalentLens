import { Test, TestingModule } from '@nestjs/testing';
import { InterviewService } from './interview.service';
import { PG_POOL } from './pg.provider';
import { OutboxService } from '../outbox';
import { GrpcClientService } from '../grpc-client';
import { RealtimeGateway } from '../realtime/realtime.gateway';

describe('InterviewService proctoring', () => {
  let service: InterviewService;
  const query = jest.fn();
  const connect = jest.fn();
  const client = {
    query,
    release: jest.fn(),
  };

  beforeEach(async () => {
    query.mockReset();
    connect.mockResolvedValue(client);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InterviewService,
        {
          provide: PG_POOL,
          useValue: { connect, query },
        },
        {
          provide: OutboxService,
          useValue: { publishEvent: jest.fn() },
        },
        {
          provide: GrpcClientService,
          useValue: {},
        },
        {
          provide: RealtimeGateway,
          useValue: {
            sendSessionInterrupted: jest.fn(),
            sendSessionResumed: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get(InterviewService);
  });

  it('buildInterruptResult computes attempts remaining', () => {
    const result = (service as any).buildInterruptResult({
      id: 's1',
      status: 'paused',
      attempt_count: 1,
      max_attempts: 3,
      current_question_index: 2,
    });
    expect(result.attempts_remaining).toBe(2);
    expect(result.forfeited).toBe(false);
  });
});
