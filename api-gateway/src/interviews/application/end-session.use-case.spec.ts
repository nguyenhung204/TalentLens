import { EndSessionUseCase } from './end-session.use-case';

function build(session: object, workflow = { signalCandidateEnd: jest.fn() }) {
  const sessions = {
    findByIdAndUserOrFail: jest.fn().mockResolvedValue(session),
  };
  const notifier = { beginSessionConcluding: jest.fn() };
  const useCase = new EndSessionUseCase(
    sessions as any,
    workflow as any,
    notifier as any,
  );
  return { useCase, notifier, workflow };
}

describe('EndSessionUseCase', () => {
  it('plays the closing line and signals the workflow', async () => {
    const { useCase, notifier, workflow } = build({
      id: 's1',
      status: 'interviewing',
      language_preference: 'vi',
    });

    await useCase.execute('user-1', 's1');

    expect(notifier.beginSessionConcluding).toHaveBeenCalledWith(
      'user-1',
      's1',
      expect.any(String),
      expect.any(Number),
      'vi',
      's1-closing',
    );
    expect(workflow.signalCandidateEnd).toHaveBeenCalledWith('s1');
  });

  it.each(['completed', 'forfeited', 'evaluating', 'system_failed'])(
    'is a no-op for a %s session',
    async (status) => {
      const { useCase, notifier, workflow } = build({ status });

      await useCase.execute('user-1', 's1');

      expect(notifier.beginSessionConcluding).not.toHaveBeenCalled();
      expect(workflow.signalCandidateEnd).not.toHaveBeenCalled();
    },
  );

  it('does not fail the request when the workflow signal fails', async () => {
    const { useCase } = build(
      { status: 'interviewing' },
      { signalCandidateEnd: jest.fn().mockRejectedValue(new Error('down')) },
    );

    await expect(useCase.execute('user-1', 's1')).resolves.toBeUndefined();
  });
});
