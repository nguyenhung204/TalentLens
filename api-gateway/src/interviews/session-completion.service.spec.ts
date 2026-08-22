import { Test, TestingModule } from '@nestjs/testing';
import { SessionCompletionService } from './session-completion.service';
import { PG_POOL } from './pg.provider';

describe('SessionCompletionService', () => {
  let service: SessionCompletionService;
  let mockClient: { query: jest.Mock; release: jest.Mock };

  beforeEach(async () => {
    mockClient = {
      query: jest.fn(),
      release: jest.fn(),
    };
    const mockPool = {
      connect: jest.fn().mockResolvedValue(mockClient),
      query: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SessionCompletionService,
        { provide: PG_POOL, useValue: mockPool },
      ],
    }).compile();

    service = module.get(SessionCompletionService);
  });

  const event = {
    sessionId: 'session-001',
    summary: { overall: 'Good performance' },
    overall_score: 7.5,
    duration_seconds: 1800,
    scores: [
      {
        question_index: 0,
        question_text: 'Tell me about yourself',
        answer_text: 'I am a developer...',
        score: 8.0,
        feedback: { strengths: ['clear'], weaknesses: ['brief'] },
      },
    ],
  };

  it('should update session and persist scores', async () => {
    mockClient.query.mockResolvedValueOnce({}); // BEGIN
    mockClient.query.mockResolvedValueOnce({}); // UPDATE session
    mockClient.query.mockResolvedValueOnce({ rowCount: 1 }); // UPDATE qa
    mockClient.query.mockResolvedValueOnce({}); // invites
    mockClient.query.mockResolvedValueOnce({}); // campaign_candidates
    mockClient.query.mockResolvedValueOnce({}); // COMMIT

    await expect(service.handleSessionCompleted(event)).resolves.toBeUndefined();

    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE interview_sessions'),
      [
        event.overall_score,
        event.duration_seconds,
        expect.any(String),
        event.sessionId,
        null,
      ],
    );
  });

  it('persists coverage_json and evaluation_runs when matrix is present', async () => {
    const covered = {
      ...event,
      summary: {
        overallScore: 8,
        coverage: [
          {
            concept: 'polymorphism',
            status: 'covered',
            quote: 'I used polymorphism',
            source_question_index: 4,
            assigned_question_index: 1,
          },
        ],
      },
      scores: [
        {
          ...event.scores[0],
          question_index: 1,
          expected_concepts: ['polymorphism'],
        },
      ],
    };

    mockClient.query.mockResolvedValueOnce({}); // BEGIN
    mockClient.query.mockResolvedValueOnce({}); // UPDATE session
    mockClient.query.mockResolvedValueOnce({ rows: [{ id: 'run-1' }] }); // evaluation_runs
    mockClient.query.mockResolvedValueOnce({}); // evaluation_results
    mockClient.query.mockResolvedValueOnce({ rowCount: 1 }); // UPDATE qa
    mockClient.query.mockResolvedValueOnce({}); // invites
    mockClient.query.mockResolvedValueOnce({}); // campaign_candidates
    mockClient.query.mockResolvedValueOnce({}); // COMMIT

    await service.handleSessionCompleted(covered);

    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining('coverage_json'),
      expect.arrayContaining([
        expect.stringContaining('"items"'),
      ]),
    );
    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO evaluation_runs'),
      [covered.sessionId],
    );
    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO evaluation_results'),
      expect.arrayContaining(['run-1', covered.sessionId, 1]),
    );
    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining('expected_concepts'),
      expect.arrayContaining(['["polymorphism"]']),
    );
  });

  it('should rollback on error', async () => {
    mockClient.query.mockResolvedValueOnce({}); // BEGIN
    mockClient.query.mockRejectedValueOnce(new Error('DB error'));

    await expect(service.handleSessionCompleted(event)).rejects.toThrow('DB error');
    expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
  });
});
