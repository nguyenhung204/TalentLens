import { NotFoundException } from '@nestjs/common';
import { GetAnswerSubmissionUseCase } from './get-answer-submission.use-case';

describe('GetAnswerSubmissionUseCase', () => {
  it('reads recovery status through a submission row scoped to its owner', async () => {
    const submissions = {
      findBySessionAndSubmissionForUser: jest.fn().mockResolvedValue({
        submission_id: 'submission-1',
        question_id: 'question-1',
        turn_id: 'session-1:T2',
        question_index: 1,
        qa_id: 'qa-1',
        status: 'retry_wait',
        workflow_status: null,
        applied_action: null,
        error_message: 'deadline exceeded',
        updated_at: new Date('2026-01-01T00:00:00Z'),
      }),
    };
    const useCase = new GetAnswerSubmissionUseCase(submissions as any);

    await expect(
      useCase.execute('user-1', 'session-1', 'submission-1'),
    ).resolves.toEqual(
      expect.objectContaining({
        submission_id: 'submission-1',
        status: 'retry_wait',
        error_message: 'deadline exceeded',
      }),
    );
    expect(submissions.findBySessionAndSubmissionForUser).toHaveBeenCalledWith(
      'session-1',
      'submission-1',
      'user-1',
    );
  });

  it('404s when the submission does not belong to the user', async () => {
    const useCase = new GetAnswerSubmissionUseCase({
      findBySessionAndSubmissionForUser: jest.fn().mockResolvedValue(null),
    } as any);

    await expect(
      useCase.execute('user-1', 'session-1', 'submission-x'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
