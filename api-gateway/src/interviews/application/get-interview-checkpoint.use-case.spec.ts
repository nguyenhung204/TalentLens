import { NotFoundException } from '@nestjs/common';
import { GetInterviewCheckpointUseCase } from './get-interview-checkpoint.use-case';

function build(session: Record<string, unknown>) {
  const sessions = {
    findByIdAndUser: jest.fn().mockResolvedValue(session),
    countPrescribedQuestions: jest.fn().mockResolvedValue(7),
  };
  const qa = {
    findAnsweredBySession: jest.fn().mockResolvedValue([{ id: 'qa-1' }]),
  };
  const lifecycle = {
    findRecentInterrupts: jest.fn().mockResolvedValue([{ id: 'int-1' }]),
    hasValidConsent: jest
      .fn()
      .mockResolvedValue({ valid: true, acceptedAt: 'ts' }),
  };
  const useCase = new GetInterviewCheckpointUseCase(
    sessions as never,
    qa as never,
    lifecycle as never,
  );
  return { useCase, sessions, qa, lifecycle };
}

describe('GetInterviewCheckpointUseCase', () => {
  it('assembles the checkpoint from session, QA, interrupts and consent', async () => {
    const { useCase, sessions, lifecycle } = build({
      id: 's1',
      max_attempts: 5,
      attempt_count: 2,
      current_question_index: 3,
    });
    const result = await useCase.execute('u1', 's1');

    expect(sessions.findByIdAndUser).toHaveBeenCalledWith('s1', 'u1');
    expect(lifecycle.hasValidConsent).toHaveBeenCalledWith(null, 's1', 'u1');
    expect(result.completed_qa).toEqual([{ id: 'qa-1' }]);
    expect(result.current_question_index).toBe(3);
    expect(result.total_questions).toBe(7);
    expect(result.attempts_remaining).toBe(3);
    expect(result.interrupt_events).toEqual([{ id: 'int-1' }]);
    expect(result.consent).toEqual({ has_consent: true, accepted_at: 'ts' });
  });

  it('defaults attempts and index and never reports negative attempts', async () => {
    const fresh = await build({ id: 's1' }).useCase.execute('u1', 's1');
    expect(fresh.attempts_remaining).toBe(3);
    expect(fresh.current_question_index).toBe(0);

    const over = await build({
      id: 's1',
      max_attempts: 2,
      attempt_count: 9,
    }).useCase.execute('u1', 's1');
    expect(over.attempts_remaining).toBe(0);
  });

  it('propagates not-found without loading anything else', async () => {
    const { useCase, sessions, qa } = build({});
    sessions.findByIdAndUser.mockResolvedValue(null);
    await expect(useCase.execute('u', 's')).rejects.toThrow(
      new NotFoundException('Interview session not found'),
    );
    expect(qa.findAnsweredBySession).not.toHaveBeenCalled();
  });
});
