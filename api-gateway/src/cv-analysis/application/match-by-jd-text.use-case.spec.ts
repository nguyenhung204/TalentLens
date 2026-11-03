import { NotFoundException } from '@nestjs/common';
import { MatchByJdTextUseCase } from './match-by-jd-text.use-case';

describe('MatchByJdTextUseCase', () => {
  const userId = 'user-1';
  const fileId = 'file-1';
  const jdText = 'Senior TypeScript engineer';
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
    const useCase = new MatchByJdTextUseCase(
      tx as any,
      cvRepo as any,
      outbox as any,
      gateway as any,
    );
    return { commit, tx, cvRepo, outbox, gateway, useCase };
  }

  it('404s with the exact message when the CV does not exist', async () => {
    const { useCase, tx } = build({ getOwner: null });

    await expect(useCase.execute(userId, fileId, jdText)).rejects.toThrow(
      new NotFoundException('CV document not found.'),
    );
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it('publishes by_jd_text inside the tx, emits progress after commit and returns the summary', async () => {
    const { useCase, commit, outbox, gateway } = build();

    await expect(
      useCase.execute(userId, fileId, jdText, 'vi'),
    ).resolves.toEqual({
      message: 'JD match analysis triggered.',
      mode: 'by_jd_text',
      jdTextLength: jdText.length,
    });

    expect(outbox.publishEvent).toHaveBeenCalledWith(txClient, {
      aggregateType: 'cv_analysis',
      aggregateId: fileId,
      eventType: 'cv.jd_match.requested',
      topic: 'cv.jd_match.requested',
      payload: { userId, fileId, mode: 'by_jd_text', jdText, language: 'vi' },
    });
    expect(gateway.emitCvAnalysisProgress).toHaveBeenCalledWith({
      fileId,
      userId,
      status: 'processing',
      progress: 15,
      message: `Starting JD match analysis (${jdText.length} chars)...`,
    });
    expect(outbox.publishEvent.mock.invocationCallOrder[0]).toBeLessThan(
      commit.mock.invocationCallOrder[0],
    );
    expect(commit.mock.invocationCallOrder[0]).toBeLessThan(
      gateway.emitCvAnalysisProgress.mock.invocationCallOrder[0],
    );
  });

  it('defaults language to en', async () => {
    const { useCase, outbox } = build();

    await useCase.execute(userId, fileId, jdText);

    expect(outbox.publishEvent).toHaveBeenCalledWith(
      txClient,
      expect.objectContaining({
        payload: expect.objectContaining({ language: 'en' }),
      }),
    );
  });

  it('emits a failed progress event and rethrows when the tx fails', async () => {
    const boom = new Error('boom');
    const { useCase, gateway } = build({ txError: boom });

    await expect(useCase.execute(userId, fileId, jdText)).rejects.toBe(boom);
    expect(gateway.emitCvAnalysisProgress).toHaveBeenCalledWith({
      fileId,
      userId,
      status: 'failed',
      progress: 0,
      message: 'Failed to start JD match: boom',
    });
  });

  it('swallows websocket emit failures', async () => {
    const { useCase, gateway } = build();
    gateway.emitCvAnalysisProgress.mockImplementation(() => {
      throw new Error('socket down');
    });

    await expect(
      useCase.execute(userId, fileId, jdText),
    ).resolves.toMatchObject({ mode: 'by_jd_text' });
  });
});
