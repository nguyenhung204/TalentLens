import { BadRequestException, ConflictException } from '@nestjs/common';
import { InterviewService } from './interview.service';
import { SttHotwordsService } from './stt-hotwords.service';

describe('InterviewService', () => {
  it('rejects answer submission when a session is paused', async () => {
    const sessions = {
      findByIdAndUserOrFail: jest.fn().mockResolvedValue({ status: 'paused' }),
    };
    const service = new InterviewService(
      sessions as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.submitAnswer('user-1', {
        session_id: 'session-1',
        question_index: 0,
        question_id: 'workflow-question-1',
        turn_id: 'session-1:T1',
        submission_id: 'submission-1',
        question_text: 'Question',
        answer_text: 'Answer',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('writes only the durable relay row, leaving QA promotion to Temporal acceptance', async () => {
    const txClient = { id: 'tx' };
    const session = { status: 'interviewing' };
    const sessions = {
      findByIdAndUserOrFail: jest.fn().mockResolvedValue(session),
      lockForAnswerSubmission: jest.fn().mockResolvedValue(session),
    };
    const qaRepo = { upsertAnswer: jest.fn() };
    const submissions = {
      createOrGet: jest
        .fn()
        .mockResolvedValue({ created: true, row: { id: 'submission-row' } }),
    };
    const tx = { execute: jest.fn((work) => work(txClient)) };
    const grpc = {
      callSubmitAnswer: jest.fn(),
      callInitiateWorkflow: jest.fn(),
    };
    const relay = { wake: jest.fn() };
    const notifier = { sendSessionProcessing: jest.fn() };
    const service = new InterviewService(
      sessions as any,
      qaRepo as any,
      submissions as any,
      {} as any,
      {} as any,
      {} as any,
      tx as any,
      {} as any,
      grpc as any,
      {} as any,
      relay as any,
      notifier as any,
    );

    await expect(
      service.submitAnswer('user-1', {
        session_id: 'session-1',
        question_index: 1,
        question_id: 'question-1',
        turn_id: 'session-1:T2',
        submission_id: 'submission-1',
        question_text: 'Tell me about caching.',
        answer_text: 'I used Redis.',
      }),
    ).resolves.toEqual({ submission_id: 'submission-1', status: 'pending' });

    expect(submissions.createOrGet).toHaveBeenCalledWith(
      txClient,
      expect.objectContaining({
        submissionId: 'submission-1',
        questionId: 'question-1',
      }),
    );
    expect(qaRepo.upsertAnswer).not.toHaveBeenCalled();
    expect(relay.wake).toHaveBeenCalledTimes(1);
    expect(grpc.callSubmitAnswer).not.toHaveBeenCalled();
  });

  it('rejects one submission_id reused with a different payload before QA mutation', async () => {
    const sessions = {
      findByIdAndUserOrFail: jest
        .fn()
        .mockResolvedValue({ status: 'interviewing' }),
      lockForAnswerSubmission: jest
        .fn()
        .mockResolvedValue({ status: 'interviewing' }),
    };
    const qaRepo = { upsertAnswer: jest.fn() };
    const submissions = {
      createOrGet: jest.fn().mockResolvedValue({
        created: false,
        row: { payload_hash: 'different-hash', qa_id: 'qa-1' },
      }),
    };
    const service = new InterviewService(
      sessions as any,
      qaRepo as any,
      submissions as any,
      {} as any,
      {} as any,
      {} as any,
      { execute: jest.fn((work) => work({})) } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.submitAnswer('user-1', {
        session_id: 'session-1',
        question_index: 1,
        question_id: 'question-1',
        turn_id: 'session-1:T2',
        submission_id: 'submission-1',
        question_text: 'Question',
        answer_text: 'Answer',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(qaRepo.upsertAnswer).not.toHaveBeenCalled();
  });

  it('reads recovery status through a submission row scoped to its owner', async () => {
    const submissions = {
      findBySessionAndSubmissionForUser: jest.fn().mockResolvedValue({
        submission_id: 'submission-1',
        question_id: 'question-1',
        turn_id: 'session-1:T2',
        question_index: 1,
        qa_id: 'qa-1',
        status: 'retry_wait',
        workflow_status: null,
        applied_action: null,
        error_message: 'deadline exceeded',
        updated_at: new Date('2026-01-01T00:00:00Z'),
      }),
    };
    const service = new InterviewService(
      {} as any,
      {} as any,
      submissions as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.getAnswerSubmission('user-1', 'session-1', 'submission-1'),
    ).resolves.toEqual(
      expect.objectContaining({
        submission_id: 'submission-1',
        status: 'retry_wait',
        error_message: 'deadline exceeded',
      }),
    );
    expect(submissions.findBySessionAndSubmissionForUser).toHaveBeenCalledWith(
      'session-1',
      'submission-1',
      'user-1',
    );
  });

  describe('startInterview domain separation', () => {
    it('rejects start on a paused session with Cannot start session in paused', async () => {
      const sessions = {
        findByIdAndUserOrFail: jest
          .fn()
          .mockResolvedValue({ id: 'session-1', status: 'paused' }),
      };
      const lifecycle = {
        hasValidConsent: jest
          .fn()
          .mockResolvedValue({ valid: true, acceptedAt: new Date() }),
      };
      const service = new InterviewService(
        sessions as any,
        {} as any,
        {} as any,
        lifecycle as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        service.startInterview('user-1', 'session-1'),
      ).rejects.toThrow(
        new BadRequestException('Cannot start session in paused'),
      );
    });

    it('rejects start on a completed session with Cannot start session in completed', async () => {
      const sessions = {
        findByIdAndUserOrFail: jest
          .fn()
          .mockResolvedValue({ id: 'session-1', status: 'completed' }),
      };
      const lifecycle = {
        hasValidConsent: jest
          .fn()
          .mockResolvedValue({ valid: true, acceptedAt: new Date() }),
      };
      const service = new InterviewService(
        sessions as any,
        {} as any,
        {} as any,
        lifecycle as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        service.startInterview('user-1', 'session-1'),
      ).rejects.toThrow(
        new BadRequestException('Cannot start session in completed'),
      );
    });

    it('idempotently returns session when already interviewing', async () => {
      const activeSession = { id: 'session-1', status: 'interviewing' };
      const sessions = {
        findByIdAndUserOrFail: jest.fn().mockResolvedValue(activeSession),
        beginInterviewStart: jest.fn(),
      };
      const lifecycle = {
        hasValidConsent: jest
          .fn()
          .mockResolvedValue({ valid: true, acceptedAt: new Date() }),
      };
      const grpcClient = { callInitiateWorkflow: jest.fn() };
      const service = new InterviewService(
        sessions as any,
        {} as any,
        {} as any,
        lifecycle as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        grpcClient as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const result = await service.startInterview('user-1', 'session-1');
      expect(result).toBe(activeSession);
      expect(sessions.beginInterviewStart).not.toHaveBeenCalled();
      expect(grpcClient.callInitiateWorkflow).not.toHaveBeenCalled();
    });

    it('allows start on a created session and ensures workflow initiation', async () => {
      const createdSession = {
        id: 'session-1',
        status: 'created',
        job_description_id: 'jd-1',
        cv_document_id: null,
        language_preference: 'en',
      };
      const startingSession = { ...createdSession, status: 'starting' };
      const interviewingSession = { ...createdSession, status: 'interviewing' };
      const sessions = {
        findByIdAndUserOrFail: jest.fn().mockResolvedValue(createdSession),
        beginInterviewStart: jest.fn().mockResolvedValue(startingSession),
        confirmInterviewStarted: jest
          .fn()
          .mockResolvedValue(interviewingSession),
      };
      const lifecycle = {
        hasValidConsent: jest
          .fn()
          .mockResolvedValue({ valid: true, acceptedAt: new Date() }),
      };
      const grpcClient = {
        callInitiateWorkflow: jest.fn().mockResolvedValue({}),
      };
      const service = new InterviewService(
        sessions as any,
        {} as any,
        {} as any,
        lifecycle as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        grpcClient as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const result = await service.startInterview('user-1', 'session-1');
      expect(sessions.beginInterviewStart).toHaveBeenCalledWith(
        'session-1',
        'user-1',
      );
      expect(grpcClient.callInitiateWorkflow).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'session-1', jdId: 'jd-1' }),
      );
      expect(sessions.confirmInterviewStarted).toHaveBeenCalledWith(
        'session-1',
        'user-1',
      );
      expect(result).toEqual(interviewingSession);
    });
  });
});

describe('SttHotwordsService', () => {
  it('reads JD and CV data via repository boundaries', async () => {
    const sessionQuery = {
      getSession: jest.fn().mockResolvedValue({
        job_description_id: 'jd-1',
        cv_document_id: 'cv-1',
      }),
    };
    const jobDescriptions = {
      getCompetencies: jest.fn().mockResolvedValue({
        skills: ['TypeScript', 'PostgreSQL'],
      }),
    };
    const cvs = {
      getStructuredData: jest.fn().mockResolvedValue({
        skills: ['TypeScript', 'Redis'],
      }),
    };
    const service = new SttHotwordsService(
      sessionQuery as any,
      jobDescriptions as any,
      cvs as any,
    );

    const hotwords = await service.getSttHotwordsForSession('session-1');

    expect(jobDescriptions.getCompetencies).toHaveBeenCalledWith('jd-1');
    expect(cvs.getStructuredData).toHaveBeenCalledWith('cv-1');
    expect(hotwords).toContain('TypeScript');
  });

  it('falls back to extracting tech hotwords from raw JD text when competencies are missing', async () => {
    const sessionQuery = {
      getSession: jest.fn().mockResolvedValue({
        job_description_id: 'jd-2',
      }),
    };
    const jobDescriptions = {
      findById: jest.fn().mockResolvedValue({
        id: 'jd-2',
        title: 'Backend Software Engineer',
        description_text: 'Role requiring backend microservices experience with Node.js and PostgreSQL.',
        competencies: null,
      }),
    };
    const cvs = {
      getStructuredData: jest.fn().mockResolvedValue(null),
    };
    const service = new SttHotwordsService(
      sessionQuery as any,
      jobDescriptions as any,
      cvs as any,
    );

    const hotwords = await service.getSttHotwordsForSession('session-2');
    expect(jobDescriptions.findById).toHaveBeenCalledWith('jd-2');
    expect(hotwords).toContain('backend');
    expect(hotwords).toContain('Node.js');
    expect(hotwords).toContain('PostgreSQL');
    expect(hotwords).toContain('microservices');
  });
});
