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
        submission_id: 'submission-1',
        question_text: 'Question',
        answer_text: 'Answer',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('writes QA and durable relay row atomically, then wakes delivery without direct gRPC', async () => {
    const txClient = { id: 'tx' };
    const session = { status: 'interviewing' };
    const qa = { id: 'qa-1', session_id: 'session-1' };
    const sessions = {
      findByIdAndUserOrFail: jest.fn().mockResolvedValue(session),
      lockForAnswerSubmission: jest.fn().mockResolvedValue(session),
    };
    const qaRepo = { upsertAnswer: jest.fn().mockResolvedValue(qa) };
    const submissions = {
      createOrGet: jest.fn().mockResolvedValue({ created: true, row: { id: 'submission-row' } }),
      attachQAForSession: jest.fn(),
    };
    const tx = { execute: jest.fn((work) => work(txClient)) };
    const grpc = { callSubmitAnswer: jest.fn(), callInitiateWorkflow: jest.fn() };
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

    await expect(service.submitAnswer('user-1', {
      session_id: 'session-1',
      question_index: 1,
      question_id: 'question-1',
      submission_id: 'submission-1',
      question_text: 'Tell me about caching.',
      answer_text: 'I used Redis.',
    })).resolves.toEqual(qa);

    expect(submissions.createOrGet).toHaveBeenCalledWith(
      txClient,
      expect.objectContaining({ submissionId: 'submission-1', questionId: 'question-1' }),
    );
    expect(qaRepo.upsertAnswer).toHaveBeenCalledWith(expect.any(Object), txClient);
    expect(submissions.attachQAForSession).toHaveBeenCalledWith(
      txClient, 'session-1', 'submission-1', 'qa-1',
    );
    expect(relay.wake).toHaveBeenCalledTimes(1);
    expect(grpc.callSubmitAnswer).not.toHaveBeenCalled();
  });

  it('rejects one submission_id reused with a different payload before QA mutation', async () => {
    const sessions = {
      findByIdAndUserOrFail: jest.fn().mockResolvedValue({ status: 'interviewing' }),
      lockForAnswerSubmission: jest.fn().mockResolvedValue({ status: 'interviewing' }),
    };
    const qaRepo = { upsertAnswer: jest.fn() };
    const submissions = {
      createOrGet: jest.fn().mockResolvedValue({
        created: false,
        row: { payload_hash: 'different-hash', qa_id: 'qa-1' },
      }),
    };
    const service = new InterviewService(
      sessions as any, qaRepo as any, submissions as any, {} as any, {} as any,
      {} as any, { execute: jest.fn((work) => work({})) } as any, {} as any,
      {} as any, {} as any, {} as any, {} as any,
    );

    await expect(service.submitAnswer('user-1', {
      session_id: 'session-1', question_index: 1, question_id: 'question-1',
      submission_id: 'submission-1', question_text: 'Question', answer_text: 'Answer',
    })).rejects.toBeInstanceOf(ConflictException);
    expect(qaRepo.upsertAnswer).not.toHaveBeenCalled();
  });

  it('reads recovery status through a submission row scoped to its owner', async () => {
    const submissions = {
      findBySessionAndSubmissionForUser: jest.fn().mockResolvedValue({
        submission_id: 'submission-1',
        question_id: 'question-1',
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
      {} as any, {} as any, submissions as any, {} as any, {} as any,
      {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any,
    );

    await expect(
      service.getAnswerSubmission('user-1', 'session-1', 'submission-1'),
    ).resolves.toEqual(expect.objectContaining({
      submission_id: 'submission-1',
      status: 'retry_wait',
      error_message: 'deadline exceeded',
    }));
    expect(submissions.findBySessionAndSubmissionForUser).toHaveBeenCalledWith(
      'session-1', 'submission-1', 'user-1',
    );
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
});
