import { WorkflowEventsConsumer } from './workflow-events.consumer';
import { isNonAnswerAction, toAnswerStartMs } from './domain/workflow-events';
import { AnswerProcessedHandler } from './application/workflow-events/answer-processed.handler';
import { HandleWorkflowEventUseCase } from './application/handle-workflow-event.use-case';
import { QuestionGeneratedHandler } from './application/workflow-events/question-generated.handler';
import { StepFailedHandler } from './application/workflow-events/step-failed.handler';

describe('WorkflowEventsConsumer answer_processed receipt', () => {
  it('closes the matching durable submission and emits its real Temporal status', async () => {
    const realtime = { sendTurnProcessed: jest.fn() };
    const submissions = {
      recordWorkflowReceipt: jest.fn().mockResolvedValue({
        user_id: 'user-1',
        session_id: 'session-1',
        submission_id: 'submission-1',
        turn_id: 'session-1:T2',
        qa_id: null,
        question_index: 1,
        question_text: 'Question',
        answer_text: 'Answer',
        answer_audio_path: null,
      }),
      attachQAForSession: jest.fn(),
    };
    const consumer = new AnswerProcessedHandler(
      realtime as any,
      submissions as any,
      { upsertAnswer: jest.fn().mockResolvedValue({ id: 'qa-1' }) } as any,
      { execute: jest.fn((work) => work({})) } as any,
    );

    await (consumer as any).handle({
      sessionId: 'session-1',
      submissionId: 'submission-1',
      turnId: 'session-1:T2',
      status: 'accepted',
      appliedAction: 'clarify',
    });

    expect(submissions.recordWorkflowReceipt).toHaveBeenCalledWith(
      {
        sessionId: 'session-1',
        submissionId: 'submission-1',
        workflowStatus: 'accepted',
        appliedAction: 'clarify',
      },
      {},
    );
    expect(realtime.sendTurnProcessed).toHaveBeenCalledWith('user-1', {
      sessionId: 'session-1',
      submissionId: 'submission-1',
      turnId: 'session-1:T2',
      status: 'accepted',
      appliedAction: 'clarify',
    });
  });

  it('does not promote a stale submission into interview_qa', async () => {
    const realtime = { sendTurnProcessed: jest.fn() };
    const submissions = {
      recordWorkflowReceipt: jest.fn().mockResolvedValue({
        user_id: 'user-1',
        session_id: 'session-1',
        submission_id: 'submission-old',
        turn_id: 'session-1:T1',
        qa_id: null,
      }),
    };
    const qa = { upsertAnswer: jest.fn() };
    const consumer = new AnswerProcessedHandler(
      realtime as any,
      submissions as any,
      qa as any,
      { execute: jest.fn((work) => work({})) } as any,
    );

    await (consumer as any).handle({
      sessionId: 'session-1',
      submissionId: 'submission-old',
      turnId: 'session-1:T1',
      status: 'STALE_TURN',
    });

    expect(qa.upsertAnswer).not.toHaveBeenCalled();
  });

  function receiptConsumer() {
    const realtime = { sendTurnProcessed: jest.fn() };
    const submissions = {
      recordWorkflowReceipt: jest.fn().mockResolvedValue({
        user_id: 'user-1',
        session_id: 'session-1',
        submission_id: 'submission-1',
        turn_id: 'session-1:T2',
        qa_id: null,
        question_index: 1,
        question_text: 'Question',
        answer_text: 'Tôi nghĩ là REST, bạn nhắc lại câu hỏi được không?',
        answer_audio_path: null,
      }),
      attachQAForSession: jest.fn(),
    };
    const qa = { upsertAnswer: jest.fn().mockResolvedValue({ id: 'qa-1' }) };
    const consumer = new AnswerProcessedHandler(
      realtime as any,
      submissions as any,
      qa as any,
      { execute: jest.fn((work) => work({})) } as any,
    );
    return { consumer, qa, realtime };
  }

  it.each(['repeat', 'hold', 'meta'])(
    'keeps a spoken %s request out of interview_qa but still notifies the room',
    async (appliedAction) => {
      const { consumer, qa, realtime } = receiptConsumer();
      await (consumer as any).handle({
        sessionId: 'session-1',
        submissionId: 'submission-1',
        turnId: 'session-1:T2',
        status: 'accepted',
        appliedAction,
      });
      expect(qa.upsertAnswer).not.toHaveBeenCalled();
      expect(realtime.sendTurnProcessed).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({ status: 'accepted', appliedAction }),
      );
    },
  );

  it('promotes a partial answer spoken before a repeat request', async () => {
    const { consumer, qa } = receiptConsumer();
    await (consumer as any).handle({
      sessionId: 'session-1',
      submissionId: 'submission-1',
      turnId: 'session-1:T2',
      status: 'accepted',
      appliedAction: 'repeat_after_answer',
    });
    expect(qa.upsertAnswer).toHaveBeenCalledTimes(1);
  });
});

describe('isNonAnswerAction', () => {
  it('only matches pure interaction turns', () => {
    expect(isNonAnswerAction('repeat')).toBe(true);
    expect(isNonAnswerAction('HOLD')).toBe(true);
    expect(isNonAnswerAction('repeat_after_answer')).toBe(false);
    expect(isNonAnswerAction('next')).toBe(false);
    expect(isNonAnswerAction(undefined)).toBe(false);
  });
});

describe('WorkflowEventsConsumer poison messages', () => {
  function setup() {
    const realtime = { sendSessionEvaluation: jest.fn() };
    const deadLetters = { deadLetter: jest.fn().mockResolvedValue(undefined) };
    const sessionCompletion = { markSystemFailed: jest.fn() };
    const useCase = new HandleWorkflowEventUseCase(
      new QuestionGeneratedHandler(realtime as any),
      new AnswerProcessedHandler(
        realtime as any,
        {} as any,
        {} as any,
        { execute: jest.fn((work) => work({})) } as any,
      ),
      new StepFailedHandler(realtime as any, sessionCompletion as any),
    );
    const consumer = new WorkflowEventsConsumer(
      {} as any,
      useCase,
      deadLetters as any,
    );
    return { consumer, deadLetters, sessionCompletion };
  }

  function message(value: string, offset = '7') {
    return { key: null, value: Buffer.from(value), offset, headers: {} };
  }

  it('dead-letters malformed JSON instead of throwing (partition advances)', async () => {
    const { consumer, deadLetters } = setup();
    const msg = message('{not-json');

    await expect(
      (consumer as any).handleMessage({
        topic: 'workflow.evaluation_completed',
        partition: 2,
        message: msg,
      }),
    ).resolves.toBeUndefined();

    expect(deadLetters.deadLetter).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: 'workflow.evaluation_completed',
        partition: 2,
        message: msg,
      }),
    );
  });

  it('rethrows transient infrastructure errors so Kafka retries the offset', async () => {
    const { consumer, deadLetters, sessionCompletion } = setup();
    sessionCompletion.markSystemFailed.mockRejectedValue(
      Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' }),
    );

    await expect(
      (consumer as any).handleMessage({
        topic: 'workflow.step_failed',
        partition: 0,
        message: message(JSON.stringify({ sessionId: 'session-1' })),
      }),
    ).rejects.toThrow('connection refused');
    expect(deadLetters.deadLetter).not.toHaveBeenCalled();
  });

  it('dead-letters permanent business errors', async () => {
    const { consumer, deadLetters, sessionCompletion } = setup();
    sessionCompletion.markSystemFailed.mockRejectedValue(
      Object.assign(new Error('invalid input syntax for type uuid'), {
        code: '22P02',
      }),
    );

    await (consumer as any).handleMessage({
      topic: 'workflow.step_failed',
      partition: 0,
      message: message(JSON.stringify({ sessionId: 'not-a-uuid' })),
    });

    expect(deadLetters.deadLetter).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'invalid input syntax for type uuid',
      }),
    );
  });
});

describe('answer start promotion (PiP timeline anchor)', () => {
  it('parses the pg BIGINT string and rejects junk', () => {
    expect(toAnswerStartMs('37250')).toBe(37_250);
    expect(toAnswerStartMs(12.9)).toBe(12);
    expect(toAnswerStartMs(null)).toBeNull();
    expect(toAnswerStartMs('')).toBeNull();
    expect(toAnswerStartMs('-5')).toBeNull();
    expect(toAnswerStartMs('nope')).toBeNull();
  });

  it('promotes answer_start_ms from the receipt into interview_qa', async () => {
    const submissions = {
      recordWorkflowReceipt: jest.fn().mockResolvedValue({
        user_id: 'user-1',
        session_id: 'session-1',
        submission_id: 'submission-1',
        turn_id: 'session-1:T2',
        qa_id: null,
        question_index: 1,
        question_text: 'Question',
        answer_text: 'Answer',
        answer_audio_path: null,
        answer_start_ms: '37250',
      }),
      attachQAForSession: jest.fn(),
    };
    const qa = { upsertAnswer: jest.fn().mockResolvedValue({ id: 'qa-1' }) };
    const consumer = new AnswerProcessedHandler(
      { sendTurnProcessed: jest.fn() } as any,
      submissions as any,
      qa as any,
      { execute: jest.fn((work) => work({})) } as any,
    );

    await (consumer as any).handle({
      sessionId: 'session-1',
      submissionId: 'submission-1',
      turnId: 'session-1:T2',
      status: 'accepted',
      appliedAction: 'next',
    });

    expect(qa.upsertAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ answerStartMs: 37_250 }),
      {},
    );
  });
});
