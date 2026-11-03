import { AudioAssembledConsumer } from './audio-assembled.consumer';
import { shouldPreferOffline } from './domain/audio-assembled-transcript';
import { HandleAudioAssembledUseCase } from './application/handle-audio-assembled.use-case';

const QA_UUID = '326dff9b-1c2d-4e5f-8a9b-0c1d2e3f4a5b';

describe('AudioAssembledConsumer', () => {
  function payload(value: object | null, key?: string) {
    return {
      message: {
        key: key ? Buffer.from(key) : null,
        value: value ? Buffer.from(JSON.stringify(value)) : null,
      },
    };
  }

  function setup() {
    const qa = {
      attachAudioByQaId: jest.fn().mockResolvedValue(QA_UUID),
      attachAudioByQuestionIndex: jest.fn().mockResolvedValue(QA_UUID),
      attachAudioToFirstUnassigned: jest.fn().mockResolvedValue(null),
      addCadenceSignal: jest.fn(),
      addSttFeedback: jest.fn(),
      findById: jest.fn().mockResolvedValue({ answer_text: '' }),
      markOfflineTranscriptFailed: jest.fn(),
      recordOfflineTranscriptKept: jest.fn(),
      replaceWithOfflineTranscript: jest.fn(),
      getOfflineTranscriptProgress: jest
        .fn()
        .mockResolvedValue({ withAudio: 1, decided: 1 }),
    };
    const idempotency = {
      isAlreadyProcessed: jest.fn().mockResolvedValue(false),
      markAsProcessed: jest.fn(),
    };
    const deadLetters = { deadLetter: jest.fn().mockResolvedValue(undefined) };
    const consumer = new AudioAssembledConsumer(
      { get: jest.fn().mockReturnValue('localhost:9092') } as any,
      idempotency as any,
      deadLetters as any,
      new HandleAudioAssembledUseCase(qa as any),
    );
    return { consumer, qa, idempotency, deadLetters };
  }

  it('dead-letters a malformed payload instead of dropping it', async () => {
    const { consumer, deadLetters } = setup();
    const message = {
      key: Buffer.from('evt-bad'),
      value: Buffer.from('{not json'),
    };

    await expect(
      (consumer as any).handleMessage({
        topic: 'audio.assembled',
        partition: 0,
        message,
      }),
    ).resolves.toBeUndefined();

    expect(deadLetters.deadLetter).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: 'audio.assembled',
        partition: 0,
        message,
        eventId: 'evt-bad',
      }),
    );
  });

  it('skips duplicate messages before touching interview_qa', async () => {
    const { consumer, qa, idempotency } = setup();
    idempotency.isAlreadyProcessed.mockResolvedValue(true);

    await (consumer as any).handleMessage(
      payload({
        event_id: 'evt-1',
        sessionId: 'session-1',
        questionId: QA_UUID,
        minioPath: 'audio.wav',
      }),
    );

    expect(qa.attachAudioByQaId).not.toHaveBeenCalled();
  });

  it('maps a UUID question to its QA row through the repository', async () => {
    const { consumer, qa, idempotency } = setup();
    await (consumer as any).handleMessage(
      payload({
        event_id: 'evt-2',
        session_id: 'session-1',
        question_id: QA_UUID,
        minio_path: 'audio.wav',
      }),
    );

    expect(qa.attachAudioByQaId).toHaveBeenCalledWith(
      'session-1',
      QA_UUID,
      'audio.wav',
    );
    expect(idempotency.markAsProcessed).toHaveBeenCalledWith(
      'evt-2',
      'audio.assembled',
    );
  });

  it('maps numeric question IDs by question index', async () => {
    const { consumer, qa } = setup();
    qa.attachAudioByQuestionIndex.mockResolvedValue(QA_UUID);
    await (consumer as any).handleMessage(
      payload({
        event_id: 'evt-3',
        sessionId: 'session-1',
        questionId: '3',
        minioPath: 'audio.wav',
      }),
    );

    expect(qa.attachAudioByQuestionIndex).toHaveBeenCalledWith(
      'session-1',
      3,
      'audio.wav',
    );
  });

  it('writes offline transcript decisions through the repository', async () => {
    const { consumer, qa } = setup();
    qa.findById.mockResolvedValue({ answer_text: 'short answer' });
    await (consumer as any).handleMessage(
      payload({
        event_id: 'evt-4',
        sessionId: 'session-1',
        questionId: QA_UUID,
        minioPath: 'audio.wav',
        offline_transcript: 'a substantially longer and clearer answer',
      }),
    );

    expect(qa.replaceWithOfflineTranscript).toHaveBeenCalledWith(
      QA_UUID,
      'a substantially longer and clearer answer',
      'short answer',
    );
  });

  it('keeps earlier soft-turn answers when the latest turn gets an offline transcript', async () => {
    const { consumer, qa } = setup();
    qa.findById.mockResolvedValue({
      answer_text: 'alpha bravo charlie delta\nsecond turn live answer text',
    });
    await (consumer as any).handleMessage(
      payload({
        event_id: 'evt-4b',
        sessionId: 'session-1',
        questionId: QA_UUID,
        minioPath: 'audio.wav',
        offline_transcript: 'second turn offline answer text',
      }),
    );

    expect(qa.replaceWithOfflineTranscript).toHaveBeenCalledWith(
      QA_UUID,
      'alpha bravo charlie delta\nsecond turn offline answer text',
      'alpha bravo charlie delta\nsecond turn live answer text',
    );
  });

  it('does not duplicate earlier turns when the offline text already covers them', async () => {
    const { consumer, qa } = setup();
    qa.findById.mockResolvedValue({
      answer_text: 'first turn answer text\nsecond turn live answer text',
    });
    await (consumer as any).handleMessage(
      payload({
        event_id: 'evt-4c',
        sessionId: 'session-1',
        questionId: QA_UUID,
        minioPath: 'audio.wav',
        offline_transcript:
          'first turn answer text second turn offline answer text',
      }),
    );

    expect(qa.replaceWithOfflineTranscript).toHaveBeenCalledWith(
      QA_UUID,
      'first turn answer text second turn offline answer text',
      'first turn answer text\nsecond turn live answer text',
    );
  });

  it('stores STT confidence and clip data under feedback.stt (P5)', async () => {
    const { consumer, qa } = setup();
    await (consumer as any).handleMessage(
      payload({
        event_id: 'evt-5',
        session_id: 'session-1',
        question_id: QA_UUID,
        minio_path: 'audio.wav',
        clip_ratio: 0.031,
        clipped: true,
        stt: {
          avgLogprob: -0.62,
          lowConfidence: false,
          hallucinationDropped: 1,
          source: 'live',
          segments: [
            {
              startMs: 0,
              endMs: 900,
              text: 'Em làm backend',
              avgLogprob: -0.3,
              lowConfidence: false,
            },
            {
              startMs: 900,
              endMs: 1800,
              text: 'hai năm',
              avgLogprob: -1.2,
              lowConfidence: true,
            },
          ],
        },
      }),
    );

    expect(qa.addSttFeedback).toHaveBeenCalledWith(QA_UUID, {
      avgLogprob: -0.62,
      // Hard clipping makes the transcript unreliable even if STT was sure.
      lowConfidence: true,
      clipRatio: 0.031,
      clipped: true,
      hallucinationDropped: 1,
      source: 'live',
      segments: [
        {
          startMs: 0,
          endMs: 900,
          text: 'Em làm backend',
          avgLogprob: -0.3,
          lowConfidence: false,
        },
        {
          startMs: 900,
          endMs: 1800,
          text: 'hai năm',
          avgLogprob: -1.2,
          lowConfidence: true,
        },
      ],
    });
  });

  it('keeps sanitized session hotwords under feedback.stt.hotwords', async () => {
    const { consumer, qa } = setup();
    await (consumer as any).handleMessage(
      payload({
        event_id: 'evt-5b',
        session_id: 'session-1',
        question_id: QA_UUID,
        minio_path: 'audio.wav',
        stt: {
          avgLogprob: -0.4,
          hotwords: ['PostgreSQL', '', 42, '  Docker  ', 'x'.repeat(80)],
        },
      }),
    );

    const stored = qa.addSttFeedback.mock.calls[0][1];
    expect(stored.hotwords).toEqual(['PostgreSQL', 'Docker', 'x'.repeat(40)]);
  });

  it('does not write feedback.stt when the event carries no STT/clip data', async () => {
    const { consumer, qa } = setup();
    await (consumer as any).handleMessage(
      payload({
        event_id: 'evt-6',
        sessionId: 'session-1',
        questionId: QA_UUID,
        minioPath: 'audio.wav',
      }),
    );
    expect(qa.addSttFeedback).not.toHaveBeenCalled();
  });
});

describe('shouldPreferOffline guards (ported from ai-service)', () => {
  it('rejects CTA / video-outro hallucinations', () => {
    expect(shouldPreferOffline('', 'Hãy subscribe cho kênh nhé')).toBe(false);
    expect(shouldPreferOffline('', 'Cảm ơn các bạn đã xem video')).toBe(false);
  });

  it('rejects an offline text sharing no token with a 3+ token live answer', () => {
    expect(
      shouldPreferOffline(
        'em làm backend với nodejs',
        'the weather is nice today friends',
      ),
    ).toBe(false);
  });

  it('still prefers a richer offline text that agrees with live', () => {
    expect(
      shouldPreferOffline(
        'em làm backend',
        'em làm backend với Node.js khoảng hai năm',
      ),
    ).toBe(true);
    expect(shouldPreferOffline('', 'em làm backend')).toBe(true);
  });
});
