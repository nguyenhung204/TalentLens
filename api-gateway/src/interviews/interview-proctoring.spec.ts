import { InterviewProctoringService } from './interview-proctoring.service';

describe('InterviewProctoringService', () => {
  it('buildInterruptResult computes attempts remaining', () => {
    const service = new InterviewProctoringService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const result = service.buildInterruptResult({
      id: 's1',
      status: 'paused',
      attempt_count: 1,
      max_attempts: 3,
      current_question_index: 2,
    } as any);
    expect(result.attempts_remaining).toBe(2);
    expect(result.forfeited).toBe(false);
  });
});
