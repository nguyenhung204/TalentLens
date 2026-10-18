import {
  InterviewMediaRepository,
  ttsClipKeyPattern,
} from './interview-media.repository';
import { DatabaseService } from '../database.service';

describe('InterviewMediaRepository TTS playhead', () => {
  const query = jest.fn();
  const repository = new InterviewMediaRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue({ rows: [], rowCount: 1 });
  });

  it('matches the exact question key, never a soft-turn sibling', () => {
    const re = new RegExp(ttsClipKeyPattern('hr-q-2'));
    expect(re.test('s3://b/sessions/s/tts/hr-q-2-69b56d0cf8c9.wav')).toBe(true);
    expect(
      re.test('s3://b/sessions/s/tts/hr-q-2-encourage-1-4c1ef70633ab.wav'),
    ).toBe(false);
    expect(re.test('s3://b/sessions/s/tts/hr-q-20-abc.wav')).toBe(false);
    // '_' in a sanitised id is literal (it was a LIKE wildcard).
    const underscored = new RegExp(ttsClipKeyPattern('a b'));
    expect(underscored.test('/tts/a_b-abc.wav')).toBe(true);
    expect(underscored.test('/tts/aXb-abc.wav')).toBe(false);
  });

  it('updates one row selected by the provisional start', async () => {
    await repository.updateTtsPlayhead('s1', 'hr-q-2', 41_250.9, 40_000);

    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('minio_path ~ $3');
    expect(sql).toContain('start_ms = $4::int');
    expect(sql).toContain('LIMIT 1');
    expect(sql).not.toContain('LIKE');
    expect(values).toEqual([41_250, 's1', ttsClipKeyPattern('hr-q-2'), 40_000]);
  });

  it('falls back to the newest exact clip when the provisional start is unknown', async () => {
    await repository.updateTtsPlayhead('s1', 'hr-q-1', 5_000);
    const [, values] = query.mock.calls[0] as [string, unknown[]];
    expect(values[3]).toBeNull();
  });
});
