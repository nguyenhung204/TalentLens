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
    const client = { sentinel: 'tx-client' };
    const state = { committed: false };
    const tx = {
      execute: jest.fn(async (work: (c: unknown) => Promise<unknown>) => {
        const result = await work(client);
        state.committed = true;
        return result;
      }),
    };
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
        tx as any,
        submissions as any,
        grpc as any,
        config as any,
      ),
      client,
      tx,
      state,
      submissions,
      grpc,
    };
  }

  it('marks a durable row signaled only after Temporal accepts the signal', async () => {
    const { worker, client, tx, submissions, grpc } = setup();
    await worker.poll();

    expect(grpc.callSubmitAnswer).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-1',
        submissionId: 'submission-1',
        questionId: 'question-1',
      }),
      { deadlineMs: 6000 },
    );
    expect(submissions.claimForDelivery).toHaveBeenCalledWith(
      client,
      10,
      expect.any(Number),
    );
    expect(submissions.markSignaled).toHaveBeenCalledWith('row-1', 'lease-1');
    expect(submissions.markRetryWait).not.toHaveBeenCalled();
    expect(tx.execute).toHaveBeenCalledTimes(1);
  });

  it('moves an uncertain gRPC failure into retry_wait under the active lease', async () => {
    const { worker, submissions, grpc } = setup();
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
    const { worker, state, submissions, grpc } = setup();
    grpc.callSubmitAnswer.mockImplementation(async () => {
      expect(state.committed).toBe(true);
      return { acknowledged: true };
    });
    submissions.markSignaled.mockResolvedValue(false);

    await worker.poll();

    expect(submissions.markSignaled).toHaveBeenCalledWith('row-1', 'lease-1');
    expect(submissions.markRetryWait).not.toHaveBeenCalled();
  });
  it('derives a lease longer than the worst-case retry budget of a claim', () => {
    const worker = new AnswerSubmissionRelayWorker(
      { execute: jest.fn() } as any,
      {} as any,
      {} as any,
      { get: jest.fn().mockReturnValue(undefined) } as any,
    );
    // 2 waves x (4 attempts x 6s + 3 x 5.5s backoff + 2s) = 85s, plus margin.
    expect(worker['leaseSeconds']).toBeGreaterThanOrEqual(85);
    expect(worker['concurrency']).toBe(5);
  });

  it('delivers rows with bounded concurrency instead of one by one', async () => {
    const { worker, submissions, grpc } = setup();
    const rows = Array.from({ length: 10 }, (_, i) => ({
      ...row,
      id: `row-${i}`,
      submission_id: `submission-${i}`,
      lease_token: `lease-${i}`,
    }));
    submissions.claimForDelivery.mockResolvedValue(rows);
    let inFlight = 0;
    let maxInFlight = 0;
    const releases: Array<() => void> = [];
    grpc.callSubmitAnswer.mockImplementation(
      () =>
        new Promise((resolve) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          releases.push(() => {
            inFlight -= 1;
            resolve({ acknowledged: true });
          });
        }),
    );

    const polled = worker.poll();
    for (let i = 0; i < 10; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      releases.shift()?.();
    }
    while (releases.length) {
      await new Promise((resolve) => setImmediate(resolve));
      releases.shift()?.();
    }
    await polled;

    expect(maxInFlight).toBe(5);
    expect(submissions.markSignaled).toHaveBeenCalledTimes(10);
  });

  it('keeps delivering the other rows when one outcome write fails', async () => {
    const { worker, submissions } = setup();
    submissions.claimForDelivery.mockResolvedValue([
      row,
      { ...row, id: 'row-2', lease_token: 'lease-2' },
    ]);
    submissions.markSignaled
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce(true);
    submissions.markRetryWait.mockRejectedValueOnce(new Error('db down'));

    await expect(worker.poll()).resolves.toBeUndefined();
    expect(submissions.markSignaled).toHaveBeenCalledWith('row-2', 'lease-2');
  });
});
