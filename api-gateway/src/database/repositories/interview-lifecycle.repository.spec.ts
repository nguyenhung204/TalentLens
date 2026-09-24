import { InterviewLifecycleRepository } from './interview-lifecycle.repository';
import { DatabaseService } from '../database.service';

describe('InterviewLifecycleRepository resumeIfPaused', () => {
  const query = jest.fn();
  const db = { query } as unknown as DatabaseService;
  const repository = new InterviewLifecycleRepository(db);

  beforeEach(() => {
    query.mockReset();
  });

  it('verifies resumeIfPaused only resets status and paused_at, preserving all interview progress and identity', async () => {
    const mockClient = { query: jest.fn() };
    const existingSession = {
      id: 'session-123',
      user_id: 'user-456',
      status: 'interviewing',
      paused_at: null,
      current_question_index: 3,
      attempt_count: 2,
      max_attempts: 3,
      job_description_id: 'jd-789',
      cv_document_id: 'cv-101',
      invitation_id: 'inv-202',
      created_at: new Date('2026-01-01T00:00:00Z'),
      started_at: new Date('2026-01-01T00:01:00Z'),
    };

    mockClient.query.mockResolvedValueOnce({ rows: [existingSession] });

    const result = await repository.resumeIfPaused(
      mockClient as any,
      'session-123',
    );

    expect(mockClient.query).toHaveBeenCalledTimes(1);
    const [sql, params] = mockClient.query.mock.calls[0] as [string, unknown[]];

    // Assert SQL only modifies status and paused_at
    expect(sql).toContain("SET status = 'interviewing', paused_at = NULL");
    expect(sql).toContain("WHERE id = $1 AND status = 'paused'");
    expect(sql).toContain('RETURNING *');
    expect(params).toEqual(['session-123']);

    // Invariant: SQL must NEVER overwrite or reset progress or identity fields
    expect(sql).not.toContain('current_question_index');
    expect(sql).not.toContain('attempt_count');
    expect(sql).not.toContain('job_description_id');
    expect(sql).not.toContain('cv_document_id');
    expect(sql).not.toContain('invitation_id');
    expect(sql).not.toContain('user_id');

    // Assert returned row maintains preserved state
    expect(result.current_question_index).toBe(3);
    expect(result.attempt_count).toBe(2);
    expect(result.max_attempts).toBe(3);
    expect(result.status).toBe('interviewing');
    expect(result.paused_at).toBeNull();
  });
});
