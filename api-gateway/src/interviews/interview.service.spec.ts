import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, BadRequestException } from '@nestjs/common';

// Mock the generated gRPC modules to avoid @grpc/grpc-js resolution in tests
jest.mock('../../../generated/ts/ai_service', () => ({
  AIServiceClient: jest.fn(),
}));
jest.mock('../../../generated/ts/workflow_service', () => ({
  WorkflowServiceClient: jest.fn(),
  Granularity: { DAILY: 0, WEEKLY: 1, MONTHLY: 2 },
}));
jest.mock('../grpc-client/proto-client', () => ({
  createAIServiceClient: jest.fn(),
}));

import { InterviewService } from './interview.service';
import { SessionCompletionService } from './session-completion.service';
import { SttHotwordsService } from './stt-hotwords.service';
import { SessionQueryService } from './session-query.service';
import { OutboxService } from '../outbox';
import { PG_POOL } from './pg.provider';
import { GrpcClientService } from '../grpc-client';
import { SESSION_REALTIME_NOTIFIER } from './session-realtime.notifier';

describe('InterviewService', () => {
  let service: InterviewService;
  let mockPool: {
    connect: jest.Mock;
    query: jest.Mock;
  };
  let mockOutboxService: { publishEvent: jest.Mock };
  let mockClient: {
    query: jest.Mock;
    release: jest.Mock;
  };
  let mockRealtimeNotifier: {
    sendSessionProcessing: jest.Mock;
    sendSessionInterrupted: jest.Mock;
    sendSessionResumed: jest.Mock;
    ensureTtsSuspended: jest.Mock;
    beginSessionConcluding: jest.Mock;
  };

  beforeEach(async () => {
    mockClient = {
      query: jest.fn(),
      release: jest.fn(),
    };

    mockPool = {
      connect: jest.fn().mockResolvedValue(mockClient),
      query: jest.fn(),
    };

    mockOutboxService = {
      publishEvent: jest.fn().mockResolvedValue('event-id-123'),
    };

    const mockGrpcClientService = {
      callSubmitAnswer: jest.fn().mockResolvedValue({
        acknowledged: true,
        nextAction: 'next_question',
      }),
      callInitiateWorkflow: jest
        .fn()
        .mockResolvedValue({ workflowId: 'wf-123', status: 'initiated' }),
    };

    mockRealtimeNotifier = {
      sendSessionProcessing: jest.fn(),
      sendSessionInterrupted: jest.fn(),
      sendSessionResumed: jest.fn(),
      ensureTtsSuspended: jest.fn(),
      beginSessionConcluding: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InterviewService,
        SessionQueryService,
        { provide: PG_POOL, useValue: mockPool },
        { provide: OutboxService, useValue: mockOutboxService },
        { provide: GrpcClientService, useValue: mockGrpcClientService },
        {
          provide: SESSION_REALTIME_NOTIFIER,
          useValue: mockRealtimeNotifier,
        },
      ],
    }).compile();

    service = module.get<InterviewService>(InterviewService);
  });

  describe('createSession', () => {
    const userId = 'user-123';
    const dto = {
      job_description_id: 'jd-456',
      cv_document_id: 'cv-789',
      language_preference: 'en' as const,
    };

    it('should create a session when job description and CV exist', async () => {
      const mockSession = {
        id: 'session-001',
        user_id: userId,
        job_description_id: dto.job_description_id,
        cv_document_id: dto.cv_document_id,
        status: 'created',
        created_at: new Date(),
      };

      // BEGIN
      mockClient.query.mockResolvedValueOnce({});
      // Validate job_description_id
      mockClient.query.mockResolvedValueOnce({
        rows: [{ id: dto.job_description_id }],
      });
      // Validate cv_document_id
      mockClient.query.mockResolvedValueOnce({
        rows: [{ id: dto.cv_document_id }],
      });
      // INSERT session
      mockClient.query.mockResolvedValueOnce({ rows: [mockSession] });
      // COMMIT
      mockClient.query.mockResolvedValueOnce({});

      const result = await service.createSession(userId, dto);

      expect(result).toEqual(mockSession);
      expect(mockOutboxService.publishEvent).toHaveBeenCalledWith(
        mockClient,
        expect.objectContaining({
          aggregateType: 'session',
          aggregateId: 'session-001',
          eventType: 'session.created',
          topic: 'session.created',
        }),
      );
    });

    it('should create a session without CV document', async () => {
      const dtoNoCv = {
        job_description_id: 'jd-456',
        language_preference: 'en' as const,
      };
      const mockSession = {
        id: 'session-002',
        user_id: userId,
        job_description_id: dtoNoCv.job_description_id,
        cv_document_id: null,
        status: 'created',
        created_at: new Date(),
      };

      mockClient.query.mockResolvedValueOnce({}); // BEGIN
      mockClient.query.mockResolvedValueOnce({
        rows: [{ id: dtoNoCv.job_description_id }],
      }); // JD exists
      mockClient.query.mockResolvedValueOnce({ rows: [mockSession] }); // INSERT
      mockClient.query.mockResolvedValueOnce({}); // COMMIT

      const result = await service.createSession(userId, dtoNoCv);

      expect(result).toEqual(mockSession);
    });

    it('should throw NotFoundException when job description does not exist', async () => {
      mockClient.query.mockResolvedValueOnce({}); // BEGIN
      mockClient.query.mockResolvedValueOnce({ rows: [] }); // JD not found
      mockClient.query.mockResolvedValueOnce({}); // ROLLBACK

      await expect(service.createSession(userId, dto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw NotFoundException when CV document does not exist', async () => {
      mockClient.query.mockResolvedValueOnce({}); // BEGIN
      mockClient.query.mockResolvedValueOnce({
        rows: [{ id: dto.job_description_id }],
      }); // JD exists
      mockClient.query.mockResolvedValueOnce({ rows: [] }); // CV not found
      mockClient.query.mockResolvedValueOnce({}); // ROLLBACK

      await expect(service.createSession(userId, dto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should rollback on error', async () => {
      mockClient.query.mockResolvedValueOnce({}); // BEGIN
      mockClient.query.mockRejectedValueOnce(new Error('DB error')); // JD query fails

      await expect(service.createSession(userId, dto)).rejects.toThrow(
        'DB error',
      );
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClient.release).toHaveBeenCalled();
    });
  });

  describe('submitAnswer', () => {
    const userId = 'user-123';
    const dto = {
      session_id: 'session-001',
      question_index: 0,
      question_text: 'Tell me about yourself',
      answer_text: 'I am a software engineer...',
      answer_audio_path: 's3://bucket/audio/answer.wav',
    };

    it('should submit an answer to an active session', async () => {
      const mockQA = {
        id: 'qa-001',
        session_id: dto.session_id,
        question_index: dto.question_index,
        question_text: dto.question_text,
        answer_text: dto.answer_text,
        answer_audio_path: dto.answer_audio_path,
        score: null,
        feedback: null,
        created_at: new Date(),
      };

      // Verify session exists and belongs to user
      mockPool.query.mockResolvedValueOnce({
        rows: [{ id: dto.session_id, user_id: userId, status: 'created' }],
      });
      // INSERT answer
      mockPool.query.mockResolvedValueOnce({ rows: [mockQA] });

      const result = await service.submitAnswer(userId, dto);

      expect(result).toEqual(mockQA);
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO interview_qa'),
        expect.arrayContaining([
          dto.session_id,
          dto.question_index,
          dto.question_text,
          dto.answer_text,
          dto.answer_audio_path,
        ]),
      );
      expect(mockPool.query.mock.calls[1][0]).toContain(
        "interview_qa.answer_text || E'\\n' || EXCLUDED.answer_text",
      );
      expect(mockRealtimeNotifier.sendSessionProcessing).toHaveBeenCalledWith(
        userId,
        dto.session_id,
      );
    });

    it('should throw NotFoundException when session does not exist', async () => {
      mockPool.query.mockResolvedValueOnce({ rows: [] });

      await expect(service.submitAnswer(userId, dto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw BadRequestException when session is completed', async () => {
      mockPool.query.mockResolvedValueOnce({
        rows: [{ id: dto.session_id, user_id: userId, status: 'completed' }],
      });

      await expect(service.submitAnswer(userId, dto)).rejects.toThrow(
        BadRequestException,
      );
    });
  });
});

describe('SessionCompletionService', () => {
  let service: SessionCompletionService;
  let mockPool: { connect: jest.Mock; query: jest.Mock };
  let mockClient: { query: jest.Mock; release: jest.Mock };

  beforeEach(async () => {
    mockClient = {
      query: jest.fn(),
      release: jest.fn(),
    };
    mockPool = {
      connect: jest.fn().mockResolvedValue(mockClient),
      query: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SessionCompletionService,
        { provide: PG_POOL, useValue: mockPool },
      ],
    }).compile();

    service = module.get(SessionCompletionService);
  });

  describe('handleSessionCompleted', () => {
    const event = {
      sessionId: 'session-001',
      summary: { overall: 'Good performance' },
      overall_score: 7.5,
      duration_seconds: 1800,
      scores: [
        {
          question_index: 0,
          question_text: 'Tell me about yourself',
          answer_text: 'I am a developer...',
          score: 8.0,
          feedback: { strengths: ['clear'], weaknesses: ['brief'] },
        },
      ],
    };

    it('should update session and persist scores', async () => {
      mockClient.query.mockResolvedValueOnce({}); // BEGIN
      mockClient.query.mockResolvedValueOnce({}); // UPDATE session
      mockClient.query.mockResolvedValueOnce({ rowCount: 1 }); // UPDATE qa score
      mockClient.query.mockResolvedValueOnce({}); // invites
      mockClient.query.mockResolvedValueOnce({}); // campaign_candidates
      mockClient.query.mockResolvedValueOnce({}); // COMMIT

      await expect(
        service.handleSessionCompleted(event),
      ).resolves.toBeUndefined();

      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE interview_sessions'),
        [
          event.overall_score,
          event.duration_seconds,
          expect.any(String),
          event.sessionId,
          null,
        ],
      );
      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining('answer_summary'),
        expect.arrayContaining([event.sessionId, 0]),
      );
    });

    it('should insert new QA records when no existing row matches', async () => {
      mockClient.query.mockResolvedValueOnce({}); // BEGIN
      mockClient.query.mockResolvedValueOnce({}); // UPDATE session
      mockClient.query.mockResolvedValueOnce({ rowCount: 0 }); // UPDATE qa - no match
      mockClient.query.mockResolvedValueOnce({}); // INSERT new qa
      mockClient.query.mockResolvedValueOnce({}); // invites
      mockClient.query.mockResolvedValueOnce({}); // campaign_candidates
      mockClient.query.mockResolvedValueOnce({}); // COMMIT

      await expect(
        service.handleSessionCompleted(event),
      ).resolves.toBeUndefined();

      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO interview_qa'),
        expect.arrayContaining([event.sessionId, 0]),
      );
    });

    it('should persist HR analysis fields from feedback', async () => {
      const richEvent = {
        ...event,
        scores: [
          {
            ...event.scores[0],
            feedback: {
              strengths: ['clear'],
              weaknesses: ['brief'],
              answer_summary: 'Candidate outlined Docker basics.',
              expected_answer_fit: 'partial_match',
              semantic_match: {
                matched_concepts: ['containers'],
                missing_concepts: ['orchestration'],
                hr_notes: 'Solid intro, missing K8s depth.',
              },
            },
          },
        ],
      };

      mockClient.query.mockResolvedValueOnce({}); // BEGIN
      mockClient.query.mockResolvedValueOnce({}); // UPDATE session
      mockClient.query.mockResolvedValueOnce({ rowCount: 1 }); // UPDATE qa
      mockClient.query.mockResolvedValueOnce({}); // invites
      mockClient.query.mockResolvedValueOnce({}); // campaign_candidates
      mockClient.query.mockResolvedValueOnce({}); // COMMIT

      await service.handleSessionCompleted(richEvent);

      expect(mockClient.query).toHaveBeenCalledWith(
        expect.stringContaining('expected_answer_fit'),
        expect.arrayContaining([
          'Candidate outlined Docker basics.',
          'partial_match',
          expect.stringContaining('hr_notes'),
        ]),
      );
    });

    it('should rollback on error', async () => {
      mockClient.query.mockResolvedValueOnce({}); // BEGIN
      mockClient.query.mockRejectedValueOnce(new Error('DB error'));

      await expect(service.handleSessionCompleted(event)).rejects.toThrow(
        'DB error',
      );
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
    });
  });
});

describe('SttHotwordsService', () => {
  let service: SttHotwordsService;
  let mockPool: { connect: jest.Mock; query: jest.Mock };

  beforeEach(async () => {
    mockPool = {
      connect: jest.fn(),
      query: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SttHotwordsService,
        SessionQueryService,
        { provide: PG_POOL, useValue: mockPool },
      ],
    }).compile();

    service = module.get(SttHotwordsService);
  });

  describe('getSttHotwordsForSession', () => {
    const sessionId = 'session-hw-1';
    const jdId = 'jd-hw-1';
    const cvId = 'cv-hw-1';

    it('should merge intersection first: entities → overlap → JD-only → CV-only', async () => {
      // getSession
      mockPool.query.mockResolvedValueOnce({
        rows: [
          {
            id: sessionId,
            job_description_id: jdId,
            cv_document_id: cvId,
          },
        ],
      });
      mockPool.query.mockResolvedValueOnce({
        rows: [
          {
            competencies: {
              skills: ['Kubernetes', 'Nodejs', 'Docker', 'React', 'TypeScript'],
            },
          },
        ],
      });
      // CV skills overlap on K8s/Node/React; unique Python; education entity
      mockPool.query.mockResolvedValueOnce({
        rows: [
          {
            structured_data: {
              skills: ['Kubernetes', 'Nodejs', 'React', 'Python'],
              education: [
                'Industrial University of Ho Chi Minh City (IUH) | Software Engineering | GPA: 3.2',
              ],
            },
          },
        ],
      });

      const hotwords = await service.getSttHotwordsForSession(sessionId);

      // entities first → intersection → JD only → CV only
      expect(hotwords[0]).toBe('IUH');
      expect(hotwords).toContain('Software Engineering');
      expect(hotwords).toEqual(
        expect.arrayContaining([
          'Kubernetes',
          'Nodejs',
          'React',
          'Docker',
          'TypeScript',
          'Python',
        ]),
      );
      expect(hotwords.length).toBeLessThanOrEqual(12);
      // Entities reserved ahead of skills
      expect(hotwords.indexOf('IUH')).toBeLessThan(hotwords.indexOf('Kubernetes'));

      expect(mockPool.query).toHaveBeenCalledTimes(3);
      expect(mockPool.query).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('competencies'),
        [jdId],
      );
      expect(mockPool.query).toHaveBeenNthCalledWith(
        3,
        expect.stringContaining('cv_documents'),
        [cvId],
      );
    });

    it('should return JD only when cv_document_id is null', async () => {
      mockPool.query.mockResolvedValueOnce({
        rows: [
          {
            id: sessionId,
            job_description_id: jdId,
            cv_document_id: null,
          },
        ],
      });
      mockPool.query.mockResolvedValueOnce({
        rows: [
          {
            competencies: { skills: ['Docker', 'Kafka', 'AWS'] },
          },
        ],
      });

      const hotwords = await service.getSttHotwordsForSession(sessionId);

      expect(hotwords).toEqual(['Docker', 'Kafka', 'AWS']);
      expect(mockPool.query).toHaveBeenCalledTimes(2);
      expect(mockPool.query).not.toHaveBeenCalledWith(
        expect.stringContaining('cv_documents'),
        expect.anything(),
      );
    });
  });
});
