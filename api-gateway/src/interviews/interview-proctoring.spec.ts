import { Test, TestingModule } from '@nestjs/testing';
import { InterviewProctoringService } from './interview-proctoring.service';
import { InterviewService } from './interview.service';
import { PG_POOL } from './pg.provider';
import { SESSION_REALTIME_NOTIFIER } from './session-realtime.notifier';

describe('InterviewProctoringService', () => {
  let service: InterviewProctoringService;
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
        InterviewProctoringService,
        {
          provide: PG_POOL,
          useValue: { connect, query },
        },
        {
          provide: InterviewService,
          useValue: { getCheckpoint: jest.fn() },
        },
        {
          provide: SESSION_REALTIME_NOTIFIER,
          useValue: {
            sendSessionInterrupted: jest.fn(),
            sendSessionResumed: jest.fn(),
            ensureTtsSuspended: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get(InterviewProctoringService);
  });

  it('buildInterruptResult computes attempts remaining', () => {
    const result = service.buildInterruptResult({
      id: 's1',
      status: 'paused',
      attempt_count: 1,
      max_attempts: 3,
      current_question_index: 2,
    } as any);
    expect(result.attempts_remaining).toBe(2);
    expect(result.forfeited).toBe(false);
  });
});
