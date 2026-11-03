import { Test, TestingModule } from '@nestjs/testing';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

// Mock the generated gRPC modules to avoid @grpc/grpc-js resolution in tests
jest.mock('../../../generated/ts/ai_service', () => ({
  AIServiceClient: jest.fn(),
}));
jest.mock('../../../generated/ts/workflow_service', () => ({
  WorkflowServiceClient: jest.fn(),
  Granularity: { DAILY: 0, WEEKLY: 1, MONTHLY: 2 },
}));
jest.mock('../grpc-client', () => ({
  GrpcClientService: jest.fn(),
  GrpcClientModule: jest.fn(),
}));

import { InterviewController } from './interview.controller';
import { CreateSessionUseCase } from './application/create-session.use-case';
import { SubmitAnswerUseCase } from './application/submit-answer.use-case';
import { GetAnswerSubmissionUseCase } from './application/get-answer-submission.use-case';
import { GetInterviewCheckpointUseCase } from './application/get-interview-checkpoint.use-case';
import { StartInterviewUseCase } from './application/start-interview.use-case';
import { EndSessionUseCase } from './application/end-session.use-case';
import { MarkAwaitingMediaUseCase } from './application/mark-awaiting-media.use-case';
import { InterviewProctoringService } from './interview-proctoring.service';
import { CreateSessionDto } from './dto/create-session.dto';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';

describe('InterviewController', () => {
  let controller: InterviewController;
  let mockService: {
    createSession: { execute: jest.Mock };
    submitAnswer: { execute: jest.Mock };
    getAnswerSubmission: { execute: jest.Mock };
  };

  const mockUser: JwtPayload = {
    sub: 'user-123',
    email: 'test@example.com',
    roles: ['candidate'],
  };

  beforeEach(async () => {
    mockService = {
      createSession: { execute: jest.fn() },
      submitAnswer: { execute: jest.fn() },
      getAnswerSubmission: { execute: jest.fn() },
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [InterviewController],
      providers: [
        { provide: CreateSessionUseCase, useValue: mockService.createSession },
        { provide: SubmitAnswerUseCase, useValue: mockService.submitAnswer },
        {
          provide: GetAnswerSubmissionUseCase,
          useValue: mockService.getAnswerSubmission,
        },
        { provide: GetInterviewCheckpointUseCase, useValue: {} },
        { provide: StartInterviewUseCase, useValue: {} },
        { provide: EndSessionUseCase, useValue: {} },
        { provide: MarkAwaitingMediaUseCase, useValue: {} },
        {
          provide: InterviewProctoringService,
          useValue: {
            interruptSession: jest.fn(),
            resumeSession: jest.fn(),
          },
        },
      ],
    }).compile();

    controller = module.get<InterviewController>(InterviewController);
  });

  describe('createSession', () => {
    it('should delegate session creation to service', async () => {
      const dto = {
        job_description_id: 'jd-456',
        cv_document_id: 'cv-789',
        language_preference: 'en' as const,
      };
      const mockSession = {
        id: 'session-001',
        user_id: mockUser.sub,
        job_description_id: dto.job_description_id,
        cv_document_id: dto.cv_document_id,
        status: 'created',
        created_at: new Date(),
      };

      mockService.createSession.execute.mockResolvedValue(mockSession);

      const result = await controller.createSession(mockUser, dto);

      expect(result).toEqual(mockSession);
      expect(mockService.createSession.execute).toHaveBeenCalledWith(
        mockUser.sub,
        dto,
      );
    });
  });

  describe('submitAnswer', () => {
    it('should delegate answer submission to service', async () => {
      const dto = {
        session_id: 'session-001',
        question_index: 0,
        question_text: 'Tell me about yourself',
        answer_text: 'I am a developer...',
        question_id: 'question-001',
        submission_id: 'submission-001',
        turn_id: 'session-001:T1',
      };
      const mockQA = {
        id: 'qa-001',
        session_id: dto.session_id,
        question_index: dto.question_index,
        question_text: dto.question_text,
        answer_text: dto.answer_text,
        answer_audio_path: null,
        score: null,
        feedback: null,
        created_at: new Date(),
      };

      mockService.submitAnswer.execute.mockResolvedValue(mockQA);

      const result = await controller.submitAnswer(mockUser, dto);

      expect(result).toEqual(mockQA);
      expect(mockService.submitAnswer.execute).toHaveBeenCalledWith(
        mockUser.sub,
        dto,
      );
    });
  });

  describe('getAnswerSubmission', () => {
    it('delegates durable receipt recovery only for the authenticated user', async () => {
      const recovered = {
        submission_id: 'submission-1',
        question_id: 'question-1',
        question_index: 0,
        qa_id: 'qa-1',
        status: 'signaled',
        workflow_status: null,
        applied_action: null,
        error_message: null,
        updated_at: new Date(),
      };
      mockService.getAnswerSubmission.execute.mockResolvedValue(recovered);

      await expect(
        controller.getAnswerSubmission(mockUser, 'session-1', 'submission-1'),
      ).resolves.toEqual(recovered);
      expect(mockService.getAnswerSubmission.execute).toHaveBeenCalledWith(
        mockUser.sub,
        'session-1',
        'submission-1',
      );
    });
  });

  describe('createSession - language_preference validation', () => {
    it('should fail validation when language_preference is missing', async () => {
      const dto = plainToInstance(CreateSessionDto, {
        job_description_id: '550e8400-e29b-41d4-a716-446655440000',
      });

      const errors = await validate(dto);
      const langError = errors.find(
        (e) => e.property === 'language_preference',
      );

      expect(langError).toBeDefined();
    });

    it('should fail validation when language_preference is invalid (not "en" or "vi")', async () => {
      const dto = plainToInstance(CreateSessionDto, {
        job_description_id: '550e8400-e29b-41d4-a716-446655440000',
        language_preference: 'fr',
      });

      const errors = await validate(dto);
      const langError = errors.find(
        (e) => e.property === 'language_preference',
      );

      expect(langError).toBeDefined();
      expect(langError!.constraints).toHaveProperty('isIn');
    });

    it('should pass validation and forward language_preference to service for valid "en"', async () => {
      const dto = plainToInstance(CreateSessionDto, {
        job_description_id: '550e8400-e29b-41d4-a716-446655440000',
        language_preference: 'en',
      });

      const errors = await validate(dto);
      const langError = errors.find(
        (e) => e.property === 'language_preference',
      );
      expect(langError).toBeUndefined();

      // Verify it passes through to the service
      const mockSession = {
        id: 'session-001',
        user_id: mockUser.sub,
        job_description_id: dto.job_description_id,
        cv_document_id: null,
        language_preference: 'en',
        status: 'created',
        created_at: new Date(),
      };
      mockService.createSession.execute.mockResolvedValue(mockSession);

      await controller.createSession(mockUser, dto);

      expect(mockService.createSession.execute).toHaveBeenCalledWith(
        mockUser.sub,
        expect.objectContaining({ language_preference: 'en' }),
      );
    });

    it('should pass validation and forward language_preference to service for valid "vi"', async () => {
      const dto = plainToInstance(CreateSessionDto, {
        job_description_id: '550e8400-e29b-41d4-a716-446655440000',
        language_preference: 'vi',
      });

      const errors = await validate(dto);
      const langError = errors.find(
        (e) => e.property === 'language_preference',
      );
      expect(langError).toBeUndefined();

      // Verify it passes through to the service
      const mockSession = {
        id: 'session-002',
        user_id: mockUser.sub,
        job_description_id: dto.job_description_id,
        cv_document_id: null,
        language_preference: 'vi',
        status: 'created',
        created_at: new Date(),
      };
      mockService.createSession.execute.mockResolvedValue(mockSession);

      await controller.createSession(mockUser, dto);

      expect(mockService.createSession.execute).toHaveBeenCalledWith(
        mockUser.sub,
        expect.objectContaining({ language_preference: 'vi' }),
      );
    });
  });
});
