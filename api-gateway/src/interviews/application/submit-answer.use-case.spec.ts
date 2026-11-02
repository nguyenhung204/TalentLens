import { BadRequestException, ConflictException } from '@nestjs/common';
import { SubmitAnswerUseCase } from './submit-answer.use-case';

const dto = {
  session_id: 'session-1',
  question_index: 1,
  question_id: 'question-1',
  turn_id: 'session-1:T2',
  submission_id: 'submission-1',
  question_text: 'Tell me about caching.',
  answer_text: 'I used Redis.',
};

function build(overrides: {
  sessions?: object;
  submissions?: object;
  tx?: object;
  relay?: object;
  notifier?: object;
}) {
  return new SubmitAnswerUseCase(
    (overrides.sessions ?? {}) as any,
    (overrides.submissions ?? {}) as any,
    (overrides.tx ?? {}) as any,
    (overrides.relay ?? {}) as any,
    (overrides.notifier ?? {}) as any,
  );
}

describe('SubmitAnswerUseCase', () => {
  it('rejects answer submission when a session is paused', async () => {
    const sessions = {
      findByIdAndUserOrFail: jest.fn().mockResolvedValue({ status: 'paused' }),
    };

    await expect(
      build({ sessions }).execute('user-1', dto),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('writes only the durable relay row, leaving QA promotion to Temporal acceptance', async () => {
    const txClient = { id: 'tx' };
    const session = { status: 'interviewing' };
    const sessions = {
      findByIdAndUserOrFail: jest.fn().mockResolvedValue(session),
      lockForAnswerSubmission: jest.fn().mockResolvedValue(session),
    };
    const submissions = {
      createOrGet: jest
        .fn()
        .mockResolvedValue({ created: true, row: { id: 'submission-row' } }),
    };
    const tx = { execute: jest.fn((work) => work(txClient)) };
    const relay = { wake: jest.fn() };
    const notifier = { sendSessionProcessing: jest.fn() };

    await expect(
      build({ sessions, submissions, tx, relay, notifier }).execute(
        'user-1',
        dto,
      ),
    ).resolves.toEqual({ submission_id: 'submission-1', status: 'pending' });

    expect(submissions.createOrGet).toHaveBeenCalledWith(
      txClient,
      expect.objectContaining({
        submissionId: 'submission-1',
        questionId: 'question-1',
        answerStartMs: null,
      }),
    );
    expect(relay.wake).toHaveBeenCalledTimes(1);
    expect(notifier.sendSessionProcessing).toHaveBeenCalledWith(
      'user-1',
      'session-1',
    );
  });

  it('rejects one submission_id reused with a different payload', async () => {
    const sessions = {
      findByIdAndUserOrFail: jest
        .fn()
        .mockResolvedValue({ status: 'interviewing' }),
      lockForAnswerSubmission: jest
        .fn()
        .mockResolvedValue({ status: 'interviewing' }),
    };
    const submissions = {
      createOrGet: jest.fn().mockResolvedValue({
        created: false,
        row: { payload_hash: 'different-hash', qa_id: 'qa-1' },
      }),
    };
    const tx = { execute: jest.fn((work) => work({})) };

    await expect(
      build({ sessions, submissions, tx }).execute('user-1', dto),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not wake the relay for an idempotent replay of the same payload', async () => {
    const sessions = {
      findByIdAndUserOrFail: jest
        .fn()
        .mockResolvedValue({ status: 'interviewing' }),
      lockForAnswerSubmission: jest
        .fn()
        .mockResolvedValue({ status: 'interviewing' }),
    };
    let storedHash = '';
    const submissions = {
      createOrGet: jest.fn(async (_c, input) => {
        storedHash = input.payloadHash;
        return { created: false, row: { payload_hash: storedHash } };
      }),
    };
    const tx = { execute: jest.fn((work) => work({})) };
    const relay = { wake: jest.fn() };

    await expect(
      build({ sessions, submissions, tx, relay }).execute('user-1', dto),
    ).resolves.toEqual({ submission_id: 'submission-1', status: 'accepted' });
    expect(relay.wake).not.toHaveBeenCalled();
  });
});
