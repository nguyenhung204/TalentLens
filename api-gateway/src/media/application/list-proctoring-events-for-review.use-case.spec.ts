import { ListProctoringEventsForReviewUseCase } from './list-proctoring-events-for-review.use-case';

const SESSION_ID = 'session-1';

function setup() {
  const events = { listForReview: jest.fn().mockResolvedValue([]) };
  const presign = {
    presignedGetObject: jest.fn().mockResolvedValue('https://signed/evidence'),
  };
  const useCase = new ListProctoringEventsForReviewUseCase(
    events as any,
    presign as any,
  );
  return { events, presign, useCase };
}

describe('ListProctoringEventsForReviewUseCase (P4)', () => {
  it('maps rows to camelCase with a presigned evidence URL', async () => {
    const { events, useCase, presign } = setup();
    events.listForReview.mockResolvedValueOnce([
      {
        id: 'pe-1',
        source: 'server',
        type: 'second_voice',
        severity: 'critical',
        started_at_ms: 12_000,
        ended_at_ms: 15_000,
        duration_ms: 3000,
        occurred_at: new Date('2026-10-18T10:00:00Z'),
        question_index: 2,
        evidence_object_key: 'sessions/s/proctor/x.jpg',
        meta: { similarity: 0.2 },
      },
    ]);
    const [dto] = await useCase.execute(SESSION_ID);
    expect(dto).toEqual({
      id: 'pe-1',
      source: 'server',
      type: 'second_voice',
      severity: 'critical',
      startedAtMs: 12_000,
      endedAtMs: 15_000,
      durationMs: 3000,
      occurredAt: '2026-10-18T10:00:00.000Z',
      questionIndex: 2,
      evidenceUrl: 'https://signed/evidence',
      meta: { similarity: 0.2 },
    });
    expect(presign.presignedGetObject).toHaveBeenCalledWith(
      'interview-platform',
      'sessions/s/proctor/x.jpg',
      300,
    );
    expect(events.listForReview).toHaveBeenCalledWith(SESSION_ID, 5000);
  });

  it('returns an empty list when the table is not migrated yet', async () => {
    const { events, useCase } = setup();
    events.listForReview.mockRejectedValueOnce(
      new Error('relation does not exist'),
    );
    await expect(useCase.execute(SESSION_ID)).resolves.toEqual([]);
  });

  it('falls back to a null evidence URL when presigning fails', async () => {
    const { events, useCase, presign } = setup();
    presign.presignedGetObject.mockRejectedValueOnce(new Error('minio down'));
    events.listForReview.mockResolvedValueOnce([
      {
        id: 'pe-2',
        source: 'client',
        type: 'tab_hidden',
        severity: 'warning',
        started_at_ms: '12',
        ended_at_ms: null,
        duration_ms: null,
        occurred_at: 'not-a-date',
        question_index: null,
        evidence_object_key: 'sessions/s/proctor/y.jpg',
        meta: null,
      },
    ]);
    const [dto] = await useCase.execute(SESSION_ID);
    expect(dto).toMatchObject({
      id: 'pe-2',
      source: 'client',
      startedAtMs: 12,
      occurredAt: '1970-01-01T00:00:00.000Z',
      evidenceUrl: null,
      meta: {},
    });
  });
});
