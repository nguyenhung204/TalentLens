import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ServiceError, Metadata, status as GrpcStatus } from '@grpc/grpc-js';
import { GrpcClientService, GrpcCircuitOpenError } from './grpc-client.service';
import { CircuitState } from './circuit-breaker';

// Mock the generated clients
jest.mock('../../../generated/ts/ai_service', () => {
  const mockClient = jest.fn().mockImplementation(() => ({
    generateQuestion: jest.fn(),
    evaluateAnswer: jest.fn(),
    streamAudio: jest.fn(),
    generateTts: jest.fn(),
    generateSessionSummary: jest.fn(),
    close: jest.fn(),
  }));
  return {
    AIServiceClient: mockClient,
    AIServiceServiceDefinition: {},
    AI_SERVICE_NAME: 'ai_service.AIService',
  };
});

jest.mock('../../../generated/ts/workflow_service', () => {
  const mockClient = jest.fn().mockImplementation(() => ({
    initiateWorkflow: jest.fn(),
    submitAnswer: jest.fn(),
    getAnalytics: jest.fn(),
    getWorkflowStatus: jest.fn(),
    close: jest.fn(),
  }));
  return {
    WorkflowServiceClient: mockClient,
    WorkflowServiceServiceDefinition: {},
    WORKFLOW_SERVICE_NAME: 'workflow_service.WorkflowService',
  };
});

jest.mock('../tracing-utils', () => ({
  injectTraceContextToGrpcMetadata: jest.fn((metadata: Metadata) => metadata),
}));

// Mock sleep to avoid real delays in tests
jest.mock('./retry-policy', () => {
  const actual = jest.requireActual('./retry-policy');
  return {
    ...actual,
    sleep: jest.fn().mockResolvedValue(undefined),
  };
});

describe('GrpcClientService', () => {
  let service: GrpcClientService;
  let mockConfigService: Partial<ConfigService>;

  beforeEach(async () => {
    mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'AI_SERVICE_URL') return 'localhost:50051';
        if (key === 'WORKFLOW_SERVICE_URL') return 'localhost:50052';
        return undefined;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GrpcClientService,
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();

    service = module.get<GrpcClientService>(GrpcClientService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('circuit breaker integration', () => {
    it('starts with CLOSED state for both services', () => {
      expect(service.getAICircuitState()).toBe(CircuitState.CLOSED);
      expect(service.getWorkflowCircuitState()).toBe(CircuitState.CLOSED);
    });

    it('throws GrpcCircuitOpenError when circuit is OPEN', async () => {
      // Trip the AI circuit breaker
      for (let i = 0; i < 5; i++) {
        service.recordFailure('ai');
      }

      expect(service.getAICircuitState()).toBe(CircuitState.OPEN);

      await expect(
        service.callGenerateQuestion({
          sessionId: 'test',
          jobDescriptionText: 'test',
          competencies: [],
          questionIndex: 0,
          isGreeting: false,
          prescribedQuestionText: '',
          expectedAnswer: '',
          questionSource: '',
        }),
      ).rejects.toThrow(GrpcCircuitOpenError);
    });

    it('workflow circuit breaker is independent from AI circuit breaker', () => {
      // Trip the AI circuit breaker
      for (let i = 0; i < 5; i++) {
        service.recordFailure('ai');
      }

      expect(service.getAICircuitState()).toBe(CircuitState.OPEN);
      expect(service.getWorkflowCircuitState()).toBe(CircuitState.CLOSED);
    });
  });

  describe('retry logic', () => {
    it('retries on transient errors up to 3 times', async () => {
      const transientError: Partial<ServiceError> = {
        code: GrpcStatus.UNAVAILABLE,
        message: 'Connection refused',
        details: 'Connection refused',
        metadata: new Metadata(),
        name: 'ServiceError',
      };

      // Access the internal AI client mock
      const mockGenerateQuestion = jest.fn();
      mockGenerateQuestion.mockImplementation(
        (_req: unknown, _meta: unknown, _opts: unknown, cb: Function) => {
          cb(transientError, null);
        },
      );

      // Force creation of the client and override its method
      (service as any).aiClient = {
        generateQuestion: mockGenerateQuestion,
        close: jest.fn(),
      };

      await expect(
        service.callGenerateQuestion({
          sessionId: 'test',
          jobDescriptionText: 'test',
          competencies: [],
          questionIndex: 0,
          isGreeting: false,
          prescribedQuestionText: '',
          expectedAnswer: '',
          questionSource: '',
        }),
      ).rejects.toMatchObject({ code: GrpcStatus.UNAVAILABLE });

      // Original call + 3 retries = 4 total calls
      expect(mockGenerateQuestion).toHaveBeenCalledTimes(4);
    });

    it('does NOT retry on non-transient errors', async () => {
      const permanentError: Partial<ServiceError> = {
        code: GrpcStatus.INVALID_ARGUMENT,
        message: 'Invalid request',
        details: 'Invalid request',
        metadata: new Metadata(),
        name: 'ServiceError',
      };

      const mockGenerateQuestion = jest.fn();
      mockGenerateQuestion.mockImplementation(
        (_req: unknown, _meta: unknown, _opts: unknown, cb: Function) => {
          cb(permanentError, null);
        },
      );

      (service as any).aiClient = {
        generateQuestion: mockGenerateQuestion,
        close: jest.fn(),
      };

      await expect(
        service.callGenerateQuestion({
          sessionId: 'test',
          jobDescriptionText: 'test',
          competencies: [],
          questionIndex: 0,
          isGreeting: false,
          prescribedQuestionText: '',
          expectedAnswer: '',
          questionSource: '',
        }),
      ).rejects.toMatchObject({ code: GrpcStatus.INVALID_ARGUMENT });

      // Only 1 call — no retries for non-transient errors
      expect(mockGenerateQuestion).toHaveBeenCalledTimes(1);
    });

    it('succeeds on retry when a transient error resolves', async () => {
      let callCount = 0;
      const transientError: Partial<ServiceError> = {
        code: GrpcStatus.UNAVAILABLE,
        message: 'Connection refused',
        details: 'Connection refused',
        metadata: new Metadata(),
        name: 'ServiceError',
      };
      const successResponse = {
        questionId: 'q1',
        questionText: 'What is TDD?',
        topic: 'testing',
        difficultyLevel: 'medium',
      };

      const mockGenerateQuestion = jest.fn();
      mockGenerateQuestion.mockImplementation(
        (_req: unknown, _meta: unknown, _opts: unknown, cb: Function) => {
          callCount++;
          if (callCount < 3) {
            cb(transientError, null);
          } else {
            cb(null, successResponse);
          }
        },
      );

      (service as any).aiClient = {
        generateQuestion: mockGenerateQuestion,
        close: jest.fn(),
      };

      const result = await service.callGenerateQuestion({
        sessionId: 'test',
        jobDescriptionText: 'test',
        competencies: [],
        questionIndex: 0,
        isGreeting: false,
        prescribedQuestionText: '',
        expectedAnswer: '',
        questionSource: '',
      });

      expect(result).toEqual(successResponse);
      expect(mockGenerateQuestion).toHaveBeenCalledTimes(3);
    });
  });

  describe('unary calls', () => {
    it('callGenerateQuestion resolves on success', async () => {
      const expected = {
        questionId: 'q1',
        questionText: 'What is TDD?',
        topic: 'testing',
        difficultyLevel: 'medium',
      };

      const mockFn = jest.fn();
      mockFn.mockImplementation(
        (_req: unknown, _meta: unknown, _opts: unknown, cb: Function) => {
          cb(null, expected);
        },
      );

      (service as any).aiClient = {
        generateQuestion: mockFn,
        close: jest.fn(),
      };

      const result = await service.callGenerateQuestion({
        sessionId: 's1',
        jobDescriptionText: 'Engineer',
        competencies: ['coding'],
        questionIndex: 0,
        isGreeting: false,
        prescribedQuestionText: '',
        expectedAnswer: '',
        questionSource: '',
      });

      expect(result).toEqual(expected);
    });

    it('callInitiateWorkflow resolves on success', async () => {
      const expected = { workflowId: 'wf1', status: 'started' };

      const mockFn = jest.fn();
      mockFn.mockImplementation(
        (_req: unknown, _meta: unknown, _opts: unknown, cb: Function) => {
          cb(null, expected);
        },
      );

      (service as any).workflowClient = {
        initiateWorkflow: mockFn,
        close: jest.fn(),
      };

      const result = await service.callInitiateWorkflow({
        sessionId: 's1',
        userId: 'u1',
        jdId: 'jd1',
        cvId: 'cv1',
        languagePreference: 'en',
        hasCv: true,
      });

      expect(result).toEqual(expected);
    });
  });

  describe('streaming calls', () => {
    it('createAudioStream throws when AI circuit is open', () => {
      for (let i = 0; i < 5; i++) {
        service.recordFailure('ai');
      }

      expect(() => service.createAudioStream()).toThrow(GrpcCircuitOpenError);
    });

    it('createAudioStream returns a stream when circuit is closed', () => {
      const mockStream = { write: jest.fn(), end: jest.fn() };
      const mockStreamAudio = jest.fn().mockReturnValue(mockStream);

      (service as any).aiClient = {
        streamAudio: mockStreamAudio,
        close: jest.fn(),
      };

      const stream = service.createAudioStream();
      expect(stream).toBe(mockStream);
    });

    it('createTTSStream throws when AI circuit is open', () => {
      for (let i = 0; i < 5; i++) {
        service.recordFailure('ai');
      }

      expect(() =>
        service.createTTSStream({
          text: 'Hello',
          voiceId: 'default',
          sessionId: 's1',
          questionId: 'q1',
          ttsStartMs: 0,
        }),
      ).toThrow(GrpcCircuitOpenError);
    });
  });

  describe('callEvaluateSession', () => {
    const request = {
      sessionId: 's1',
      jobDescriptionText: 'JD',
      competencies: [],
      turns: [],
      languagePreference: 'vi',
    };

    it('calls evaluateSession once with language metadata and a 120 s deadline', async () => {
      const evaluateSession = jest.fn(
        (_req, _md: Metadata, _opts, cb: (e: null, r: object) => void) =>
          cb(null, { overallScore: 7 }),
      );
      (service as any).aiClient = { evaluateSession };
      const before = Date.now();

      await expect(service.callEvaluateSession(request)).resolves.toEqual({
        overallScore: 7,
      });

      const [, metadata, opts] = evaluateSession.mock.calls[0] as unknown as [
        unknown,
        Metadata,
        { deadline: Date },
      ];
      expect(metadata.get('x-language-preference')).toEqual(['vi']);
      expect(metadata.get('x-has-cv')).toEqual(['false']);
      expect(opts.deadline.getTime() - before).toBeGreaterThanOrEqual(119_000);
    });

    it('does not retry a transient failure but counts it on the AI breaker', async () => {
      const error = Object.assign(new Error('unavailable'), {
        code: GrpcStatus.UNAVAILABLE,
      }) as ServiceError;
      const evaluateSession = jest.fn(
        (_req, _md, _opts, cb: (e: ServiceError) => void) => cb(error),
      );
      (service as any).aiClient = { evaluateSession };
      const recordFailure = jest.spyOn(
        (service as any).aiCircuitBreaker,
        'recordFailure',
      );

      await expect(service.callEvaluateSession(request)).rejects.toBe(error);
      expect(evaluateSession).toHaveBeenCalledTimes(1);
      expect(recordFailure).toHaveBeenCalledTimes(1);
    });

    it('fails fast while the AI circuit is open', async () => {
      const evaluateSession = jest.fn();
      (service as any).aiClient = { evaluateSession };
      for (let i = 0; i < 5; i++) service.recordFailure('ai');

      await expect(service.callEvaluateSession(request)).rejects.toThrow(
        GrpcCircuitOpenError,
      );
      expect(evaluateSession).not.toHaveBeenCalled();
    });
  });

  describe('module lifecycle', () => {
    it('closes clients on module destroy', () => {
      const aiClose = jest.fn();
      const wfClose = jest.fn();

      (service as any).aiClient = { close: aiClose };
      (service as any).workflowClient = { close: wfClose };

      service.onModuleDestroy();

      expect(aiClose).toHaveBeenCalled();
      expect(wfClose).toHaveBeenCalled();
    });
  });
});
