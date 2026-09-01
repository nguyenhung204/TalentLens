import { WorkflowEventsConsumer } from './workflow-events.consumer';

describe('WorkflowEventsConsumer answer_processed receipt', () => {
  it('closes the matching durable submission and emits its real Temporal status', async () => {
    const realtime = { sendTurnProcessed: jest.fn() };
    const submissions = {
      recordWorkflowReceipt: jest.fn().mockResolvedValue({
        user_id: 'user-1',
        session_id: 'session-1',
        submission_id: 'submission-1',
      }),
    };
    const consumer = new WorkflowEventsConsumer(
      realtime as any,
      {} as any,
      {} as any,
      submissions as any,
    );

    await (consumer as any).handleAnswerProcessed({
      sessionId: 'session-1',
      submissionId: 'submission-1',
      status: 'accepted',
      appliedAction: 'clarify',
    });

    expect(submissions.recordWorkflowReceipt).toHaveBeenCalledWith({
      sessionId: 'session-1',
      submissionId: 'submission-1',
      workflowStatus: 'accepted',
      appliedAction: 'clarify',
    });
    expect(realtime.sendTurnProcessed).toHaveBeenCalledWith('user-1', {
      sessionId: 'session-1',
      submissionId: 'submission-1',
      status: 'accepted',
      appliedAction: 'clarify',
    });
  });
});
