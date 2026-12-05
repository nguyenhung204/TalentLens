import { describe, it, expect } from 'vitest';
import {
  isJunkTranscript,
  isSubstantiveAnswer,
  mergeAnswerSegments,
  buildCommitText,
} from '@/lib/interview/transcript';
import {
  NO_SPEECH_SILENCE_MS,
  END_TURN_SILENCE_MS,
  POST_FINAL_GRACE_MS,
  SHORT_POST_FINAL_GRACE_MS,
  OPEN_ENDED_POST_FINAL_GRACE_MS,
  MAX_TURN_LISTEN_MS,
} from '@/lib/interview/timing';

describe('interactive interview transcript gates', () => {
  it('rejects mic-check and hallucination junk', () => {
    expect(isJunkTranscript('Hello?')).toBe(true);
    expect(isJunkTranscript('thanks for watching')).toBe(true);
    expect(isJunkTranscript('alo alo')).toBe(true);
    expect(isJunkTranscript('')).toBe(true);
    expect(
      isJunkTranscript(
        'The candidate is answering in English. The candidate is answering in English.',
      ),
    ).toBe(true);
    expect(
      isJunkTranscript(
        "I'd like to thank you for your support, and thank you for your support.",
      ),
    ).toBe(true);
    expect(isJunkTranscript('IT interview.')).toBe(true);
    expect(isJunkTranscript('IT interview. IT interview.')).toBe(true);
    expect(isJunkTranscript('IT interview. Technical terms:')).toBe(true);
    expect(isJunkTranscript('Technical terms:')).toBe(true);
    expect(isJunkTranscript('Phỏng vấn IT.')).toBe(true);
    expect(isJunkTranscript('Phỏng vấn IT. Thuật ngữ kỹ thuật:')).toBe(true);
    expect(isJunkTranscript('Keywords: Docker, Kubernetes.')).toBe(true);
    expect(isJunkTranscript('Đợi, đợi, đợi')).toBe(true);
  });

  it('rejects bare thank-you TTS echo', () => {
    expect(isJunkTranscript('Thank you.')).toBe(true);
    expect(isJunkTranscript('thanks')).toBe(true);
  });

  it('accepts real answers at the 6-word / 50-char floor', () => {
    expect(isSubstantiveAnswer('I used Docker and Kubernetes daily')).toBe(true);
    expect(
      isSubstantiveAnswer('I built REST APIs with NestJS for our platform'),
    ).toBe(true);
    expect(
      isSubstantiveAnswer(
        'This answer is long enough without needing six distinct words here!!',
      ),
    ).toBe(true);
  });

  it('rejects empty and tiny non-answers', () => {
    expect(isSubstantiveAnswer('ok')).toBe(false);
    expect(isSubstantiveAnswer('hi')).toBe(false);
    expect(isSubstantiveAnswer('I use Docker')).toBe(false);
    expect(isSubstantiveAnswer('I used Docker and Kubernetes')).toBe(false);
    expect(isSubstantiveAnswer('Why choose Redis here?')).toBe(false);
  });

  it('accepts short tech acronyms (aligned with gateway gate)', () => {
    expect(isSubstantiveAnswer('EPR')).toBe(true);
    expect(isSubstantiveAnswer('sql')).toBe(true);
    expect(isSubstantiveAnswer('SQL')).toBe(true);
  });

  it('merges answer segments without duplicating overlapping finals', () => {
    expect(mergeAnswerSegments('', 'I built APIs')).toBe('I built APIs');
    expect(mergeAnswerSegments('I built APIs', 'with NestJS')).toBe(
      'I built APIs with NestJS',
    );
    expect(mergeAnswerSegments('I built APIs', 'I built APIs')).toBe('I built APIs');
  });

  it('builds commit text from buffer plus latest partial', () => {
    expect(buildCommitText('I used Redis', 'for caching sessions')).toBe(
      'I used Redis for caching sessions',
    );
  });

  it('exposes dual-timer and hard-cap constants', () => {
    expect(NO_SPEECH_SILENCE_MS).toBe(15_000);
    expect(END_TURN_SILENCE_MS).toBe(6_000);
    expect(POST_FINAL_GRACE_MS).toBe(1_500);
    expect(SHORT_POST_FINAL_GRACE_MS).toBe(1_500);
    expect(OPEN_ENDED_POST_FINAL_GRACE_MS).toBe(2_500);
    expect(MAX_TURN_LISTEN_MS).toBe(180_000);
  });

  // R-06b: Vietnamese YouTube-outro hallucinations seen in a real session
  // (partial "Các bạn có thể nhớ đăng ký kênh ..." was posted as an answer).
  it('R-06b rejects YouTube outro hallucinations', () => {
    expect(
      isJunkTranscript(
        'Các bạn có thể nhớ đăng ký kênh để nhận thêm nhiều video mới nhé.',
      ),
    ).toBe(true);
    expect(isJunkTranscript('Hãy subscribe cho kênh để không bỏ lỡ những video hấp dẫn')).toBe(true);
    expect(isJunkTranscript('Nhớ like và subscribe nhé các bạn')).toBe(true);
    expect(isSubstantiveAnswer('Các bạn có thể nhớ đăng ký kênh để nhận thêm nhiều video mới nhé.')).toBe(false);
    // Real answers that merely mention a channel/video stay accepted.
    expect(
      isJunkTranscript('Tôi đã xây dựng một kênh phân phối video nội bộ bằng Kafka'),
    ).toBe(false);
  });
});
