import { AnswerSubmissionRelayWorker } from './answer-submission-relay.worker';

describe('AnswerSubmissionRelayWorker', () => {
  const row = {
    id: 'row-1',
    session_id: 'session-1',
    submission_id: 'submission-1',
    question_id: 'question-1',
    answer_text: 'Answer',
    answer_audio_path: null,
    answer_duration_ms: 1234,
    lease_token: 'lease-1',
    signal_attempt_count: 1,
  };

  function setup() {
    const client = { query: jest.fn(), release: jest.fn() };
    const db = { getClient: jest.fn().mockResolvedValue(client) };
    const submissions = {
      claimForDelivery: jest.fn().mockResolvedValue([row]),
      markSignaled: jest.fn().mockResolvedValue(true),
      markRetryWait: jest.fn().mockResolvedValue(true),
    };
    const grpc = {
      callSubmitAnswer: jest.fn().mockResolvedValue({ acknowledged: true }),
    };
    const config = { get: jest.fn().mockReturnValue(undefined) };
    return {
      worker: new AnswerSubmissionRelayWorker(
        db as any,
        submissions as any,
        grpc as any,
        config as any,
      ),
      client,
      db,
      submissions,
      grpc,
    };
  }

  it('marks a durable row signaled only after Temporal accepts the signal', async () => {
    const { worker, client, submissions, grpc } = setup();
    await worker.poll();

    expect(grpc.callSubmitAnswer).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-1',
        submissionId: 'submission-1',
        questionId: 'question-1',
      }),
    );
    expect(submissions.claimForDelivery).toHaveBeenCalledWith(client, 20, 30);
    expect(submissions.markSignaled).toHaveBeenCalledWith('row-1', 'lease-1');
    expect(submissions.markRetryWait).not.toHaveBeenCalled();
    expect(client.query).toHaveBeenCalledWith('BEGIN');
    expect(client.query).toHaveBeenCalledWith('COMMIT');
  });

  it('moves an uncertain gRPC failure into retry_wait under the active lease', async () => {
    const { worker, client, submissions, grpc } = setup();
    grpc.callSubmitAnswer.mockRejectedValue(new Error('unavailable'));

    await worker.poll();

    expect(submissions.markRetryWait).toHaveBeenCalledWith(
      'row-1',
      'lease-1',
      1,
      'unavailable',
    );
    expect(submissions.markSignaled).not.toHaveBeenCalled();
  });

  it('commits the lease before the gRPC call and cannot overwrite a receipt', async () => {
    const { worker, client, submissions, grpc } = setup();
    grpc.callSubmitAnswer.mockImplementation(async () => {
      expect(client.query).toHaveBeenLastCalledWith('COMMIT');
      return { acknowledged: true };
    });
    submissions.markSignaled.mockResolvedValue(false);

    await worker.poll();

    expect(submissions.markSignaled).toHaveBeenCalledWith('row-1', 'lease-1');
    expect(submissions.markRetryWait).not.toHaveBeenCalled();
  });
});
