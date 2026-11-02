import { HandleAudioAssembledUseCase } from './handle-audio-assembled.use-case';

const QA_UUID = '326dff9b-1c2d-4e5f-8a9b-0c1d2e3f4a5b';

function event(over: Record<string, unknown> = {}) {
  return {
    sessionId: 'session-1',
    questionId: QA_UUID,
    turnId: 'session-1:T2',
    minioPath: 'audio.wav',
    clipRatio: null,
    clipped: false,
    ...over,
  } as any;
}

function setup(opts: { submissions?: any; offlineReady?: any } = {}) {
  const qa = {
    attachAudioByQaId: jest.fn().mockResolvedValue(QA_UUID),
    attachAudioByQuestionIndex: jest.fn().mockResolvedValue(QA_UUID),
    attachAudioToFirstUnassigned: jest.fn().mockResolvedValue(null),
    addCadenceSignal: jest.fn(),
    addSttFeedback: jest.fn(),
    findById: jest.fn().mockResolvedValue({ answer_text: '' }),
    markOfflineTranscriptFailed: jest.fn(),
    recordOfflineTranscriptKept: jest.fn(),
    replaceWithOfflineTranscript: jest.fn(),
    getOfflineTranscriptProgress: jest
      .fn()
      .mockResolvedValue({ withAudio: 1, decided: 1 }),
  };
  const useCase = new HandleAudioAssembledUseCase(
    qa as any,
    opts.offlineReady,
    opts.submissions,
  );
  return { qa, useCase };
}

describe('HandleAudioAssembledUseCase', () => {
  it('reports invalid events without touching the database', async () => {
    const { useCase, qa } = setup();
    await expect(useCase.execute(event({ minioPath: '' }))).resolves.toBe(
      'invalid',
    );
    expect(qa.attachAudioByQaId).not.toHaveBeenCalled();
  });

  it('requires a turnId when the submission ledger is wired', async () => {
    const { useCase } = setup({
      submissions: { recordAudioPathForTurn: jest.fn() },
    });
    await expect(useCase.execute(event({ turnId: '' }))).resolves.toBe(
      'invalid',
    );
  });

  it('skips greeting/closing turns and soft-turn ids of them', async () => {
    const { useCase, qa } = setup();
    await expect(
      useCase.execute(event({ questionId: 'greeting' })),
    ).resolves.toBe('skipped_non_answer');
    expect(qa.attachAudioToFirstUnassigned).not.toHaveBeenCalled();
  });

  it('skips (and asks to mark processed) when no live submission exists', async () => {
    const submissions = {
      recordAudioPathForTurn: jest.fn().mockResolvedValue(null),
    };
    const { useCase, qa } = setup({ submissions });
    await expect(useCase.execute(event())).resolves.toBe(
      'skipped_no_submission',
    );
    expect(qa.attachAudioByQaId).not.toHaveBeenCalled();
  });

  it('attaches by the submission qa id and never falls back to guessing rows', async () => {
    const submissions = {
      recordAudioPathForTurn: jest.fn().mockResolvedValue({ qa_id: 'qa-9' }),
    };
    const { useCase, qa } = setup({ submissions });
    qa.attachAudioByQaId.mockResolvedValue(null);
    await expect(useCase.execute(event())).resolves.toBe('handled');
    expect(qa.attachAudioByQaId).toHaveBeenCalledWith(
      'session-1',
      'qa-9',
      'audio.wav',
    );
    expect(qa.attachAudioByQuestionIndex).not.toHaveBeenCalled();
    expect(qa.attachAudioToFirstUnassigned).not.toHaveBeenCalled();
  });

  it('maps hr-q-N ids by question index', async () => {
    const { useCase, qa } = setup();
    await useCase.execute(event({ questionId: 'hr-q-2' }));
    expect(qa.attachAudioByQuestionIndex).toHaveBeenCalledWith(
      'session-1',
      2,
      'audio.wav',
    );
  });

  it('falls back to the first unassigned row for an unknown id', async () => {
    const { useCase, qa } = setup();
    await useCase.execute(event({ questionId: 'weird-id' }));
    expect(qa.attachAudioToFirstUnassigned).toHaveBeenCalledWith(
      'session-1',
      'audio.wav',
    );
  });

  it('announces stt.offline.ready once every answer is decided', async () => {
    const offlineReady = { publish: jest.fn().mockResolvedValue(undefined) };
    const { useCase } = setup({ offlineReady });
    await useCase.execute(event());
    expect(offlineReady.publish).toHaveBeenCalledWith('session-1');
  });

  it('waits while some answers are still undecided', async () => {
    const offlineReady = { publish: jest.fn() };
    const { useCase, qa } = setup({ offlineReady });
    qa.getOfflineTranscriptProgress.mockResolvedValue({
      withAudio: 2,
      decided: 1,
    });
    await useCase.execute(event());
    expect(offlineReady.publish).not.toHaveBeenCalled();
  });

  it('still succeeds when the offline-ready publish fails', async () => {
    const offlineReady = {
      publish: jest.fn().mockRejectedValue(new Error('broker down')),
    };
    const { useCase } = setup({ offlineReady });
    await expect(useCase.execute(event())).resolves.toBe('handled');
  });
});
