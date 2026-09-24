import { WorkflowEventsConsumer } from './workflow-events.consumer';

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
    const consumer = new WorkflowEventsConsumer(
      realtime as any,
      {} as any,
      {} as any,
      submissions as any,
      { upsertAnswer: jest.fn().mockResolvedValue({ id: 'qa-1' }) } as any,
      { execute: jest.fn((work) => work({})) } as any,
    );

    await (consumer as any).handleAnswerProcessed({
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
    const consumer = new WorkflowEventsConsumer(
      realtime as any,
      {} as any,
      {} as any,
      submissions as any,
      qa as any,
      { execute: jest.fn((work) => work({})) } as any,
    );

    await (consumer as any).handleAnswerProcessed({
      sessionId: 'session-1',
      submissionId: 'submission-old',
      turnId: 'session-1:T1',
      status: 'STALE_TURN',
    });

    expect(qa.upsertAnswer).not.toHaveBeenCalled();
  });
});
