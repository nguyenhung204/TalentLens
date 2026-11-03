import { GrpcWorkflowEngine } from './grpc-workflow-engine.adapter';

const PARAMS = {
  sessionId: 's1',
  userId: 'u1',
  jdId: 'jd',
  cvId: 'cv',
  languagePreference: 'en',
  hasCv: true,
};

describe('GrpcWorkflowEngine', () => {
  it('forwards start params to gRPC', async () => {
    const grpc = { callInitiateWorkflow: jest.fn().mockResolvedValue({}) };
    await new GrpcWorkflowEngine(grpc as never).ensureStarted(PARAMS);
    expect(grpc.callInitiateWorkflow).toHaveBeenCalledWith(PARAMS);
  });

  it.each([
    'Workflow execution already started',
    'workflow already exists',
    'WorkflowExecutionAlreadyStarted: AlreadyStarted',
  ])('swallows the already-running error "%s"', async (message) => {
    const grpc = {
      callInitiateWorkflow: jest.fn().mockRejectedValue(new Error(message)),
    };
    await expect(
      new GrpcWorkflowEngine(grpc as never).ensureStarted(PARAMS),
    ).resolves.toBeUndefined();
  });

  it('rethrows every other error unchanged', async () => {
    const boom = new Error('14 UNAVAILABLE');
    const grpc = { callInitiateWorkflow: jest.fn().mockRejectedValue(boom) };
    await expect(
      new GrpcWorkflowEngine(grpc as never).ensureStarted(PARAMS),
    ).rejects.toBe(boom);
  });

  it('signals candidate end through the notify RPC', async () => {
    const grpc = { callNotifyCandidateEvent: jest.fn().mockResolvedValue({}) };
    await new GrpcWorkflowEngine(grpc as never).signalCandidateEnd('s1');
    expect(grpc.callNotifyCandidateEvent).toHaveBeenCalledWith({
      sessionId: 's1',
      eventType: 'end',
    });
  });
});
