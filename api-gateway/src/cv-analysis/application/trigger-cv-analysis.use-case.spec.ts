import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { TriggerCvAnalysisUseCase } from './trigger-cv-analysis.use-case';

describe('TriggerCvAnalysisUseCase', () => {
  const userId = 'user-1';
  const fileId = 'file-1';
  const txClient = { id: 'tx-client' };

  function build(overrides: { getOwner?: unknown; txError?: Error } = {}) {
    const commit = jest.fn();
    const tx = {
      execute: jest.fn(async (work: (c: unknown) => Promise<unknown>) => {
        if (overrides.txError) throw overrides.txError;
        const result = await work(txClient);
        commit();
        return result;
      }),
    };
    const cvRepo = {
      getOwner: jest
        .fn()
        .mockResolvedValue(
          'getOwner' in overrides ? overrides.getOwner : userId,
        ),
    };
    const outbox = { publishEvent: jest.fn().mockResolvedValue('outbox-1') };
    const gateway = { emitCvAnalysisProgress: jest.fn() };
    const useCase = new TriggerCvAnalysisUseCase(
      tx as any,
      cvRepo as any,
      outbox as any,
      gateway as any,
    );
    return { commit, tx, cvRepo, outbox, gateway, useCase };
  }

  it('404s with the exact message when the CV does not exist', async () => {
    const { useCase, tx, gateway } = build({ getOwner: null });

    await expect(useCase.execute(userId, fileId)).rejects.toThrow(
      new NotFoundException('CV document not found.'),
    );
    expect(tx.execute).not.toHaveBeenCalled();
    expect(gateway.emitCvAnalysisProgress).not.toHaveBeenCalled();
  });

  it('403s with the exact message when another user owns the CV', async () => {
    const { useCase, tx } = build({ getOwner: 'someone-else' });

    await expect(useCase.execute(userId, fileId)).rejects.toThrow(
      new ForbiddenException(
        'You do not have permission to access this CV document.',
      ),
    );
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it('writes the outbox row inside the tx and emits websocket progress only after commit', async () => {
    const { useCase, commit, tx, cvRepo, outbox, gateway } = build();

    await expect(useCase.execute(userId, fileId)).resolves.toBeUndefined();

    expect(outbox.publishEvent).toHaveBeenCalledWith(txClient, {
      aggregateType: 'cv_analysis',
      aggregateId: fileId,
      eventType: 'cv.analyze.requested',
      topic: 'cv.analyze.requested',
      payload: { userId, fileId, jdId: null },
    });
    expect(gateway.emitCvAnalysisProgress).toHaveBeenCalledWith({
      fileId,
      userId,
      status: 'processing',
      progress: 10,
      message: 'Starting CV analysis...',
    });

    // Side-effect order: ownership -> tx(outbox) -> commit -> websocket.
    const ownerOrder = cvRepo.getOwner.mock.invocationCallOrder[0];
    const txOrder = tx.execute.mock.invocationCallOrder[0];
    const publishOrder = outbox.publishEvent.mock.invocationCallOrder[0];
    const commitOrder = commit.mock.invocationCallOrder[0];
    const emitOrder =
      gateway.emitCvAnalysisProgress.mock.invocationCallOrder[0];
    expect(ownerOrder).toBeLessThan(txOrder);
    expect(txOrder).toBeLessThan(publishOrder);
    expect(publishOrder).toBeLessThan(commitOrder);
    expect(commitOrder).toBeLessThan(emitOrder);
    expect(tx.execute).toHaveBeenCalledTimes(1);
  });

  it('forwards jdId into the outbox payload', async () => {
    const { useCase, outbox } = build();

    await useCase.execute(userId, fileId, 'jd-9');

    expect(outbox.publishEvent).toHaveBeenCalledWith(
      txClient,
      expect.objectContaining({ payload: { userId, fileId, jdId: 'jd-9' } }),
    );
  });

  it('emits a failed progress event and rethrows the original error when the tx fails', async () => {
    const boom = new Error('boom');
    const { useCase, gateway } = build({ txError: boom });

    await expect(useCase.execute(userId, fileId)).rejects.toBe(boom);
    expect(gateway.emitCvAnalysisProgress).toHaveBeenCalledTimes(1);
    expect(gateway.emitCvAnalysisProgress).toHaveBeenCalledWith({
      fileId,
      userId,
      status: 'failed',
      progress: 0,
      message: 'Failed to start analysis: boom',
    });
  });

  it('swallows websocket emit failures after the commit', async () => {
    const { useCase, gateway } = build();
    gateway.emitCvAnalysisProgress.mockImplementation(() => {
      throw new Error('socket down');
    });

    await expect(useCase.execute(userId, fileId)).resolves.toBeUndefined();
    expect(gateway.emitCvAnalysisProgress).toHaveBeenCalledTimes(1);
  });
});
