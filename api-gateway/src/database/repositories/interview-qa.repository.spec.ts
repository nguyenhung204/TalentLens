import { InterviewQARepository } from './interview-qa.repository';
import { DatabaseService } from '../database.service';

describe('InterviewQARepository audio attach idempotency', () => {
  const query = jest.fn();
  const repository = new InterviewQARepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue({ rows: [] });
  });

  it('returns the row already holding this recording instead of claiming the next one', async () => {
    query.mockResolvedValue({ rows: [{ id: 'qa-1' }] });

    const rowId = await repository.attachAudioToFirstUnassigned(
      'session-1',
      'sessions/session-1/q1.wav',
    );

    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(rowId).toBe('qa-1');
    expect(sql).toContain('answer_audio_path = $1');
    expect(sql).toContain('WHERE NOT EXISTS (SELECT 1 FROM existing)');
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql.indexOf('SELECT id FROM existing')).toBeLessThan(
      sql.indexOf('SELECT id FROM claimed'),
    );
    expect(values).toEqual(['sessions/session-1/q1.wav', 'session-1']);
  });

  it('returns null when nothing is attached and no row is free', async () => {
    await expect(
      repository.attachAudioToFirstUnassigned('session-1', 'a.wav'),
    ).resolves.toBeNull();
  });

  it('applies the offline transcript only once (redelivery keeps the live text)', async () => {
    await repository.replaceWithOfflineTranscript('qa-1', 'offline', 'live');

    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain(
      "COALESCE(feedback->>'transcript_source', '') <> 'offline'",
    );
    expect(values).toEqual(['offline', 'live', 'qa-1']);
  });

  it('never overwrites a transcript an HR reviewer already corrected', async () => {
    await repository.replaceWithOfflineTranscript('qa-1', 'offline', 'live');

    const [sql] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('AND answer_text_corrected_at IS NULL');
  });
});

describe('InterviewQARepository answer start (migration 48)', () => {
  const query = jest.fn();
  const repository = new InterviewQARepository({
    query,
  } as unknown as DatabaseService);

  it('stores answer_start_ms following the newest turn like the audio path', async () => {
    query.mockResolvedValue({ rows: [{ id: 'qa-1' }] });
    await repository.upsertAnswer({
      sessionId: 's1',
      questionIndex: 1,
      questionText: 'Q',
      answerText: 'A',
      answerStartMs: 37_250,
    });
    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain(
      'answer_start_ms = COALESCE(EXCLUDED.answer_start_ms, interview_qa.answer_start_ms)',
    );
    expect(values[5]).toBe(37_250);
  });
});
