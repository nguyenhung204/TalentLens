import { describe, expect, it, vi } from 'vitest';
import { needsTranslation, translateSessionReport } from '@/lib/report-translate';
import type { SessionDetail } from '@/types/report';

const session = (): SessionDetail => ({
  id: 's1',
  status: 'completed',
  overall_score: 4,
  summary: {
    summaryText: 'Ứng viên trình bày rõ ràng.\n[needs_human_review]',
    strengths: ['Có 5 năm kinh nghiệm backend.', 'Clear structure and examples'],
    recommendations: ['Nên chuẩn bị ví dụ cụ thể.'],
  },
  created_at: null,
  started_at: null,
  completed_at: null,
  questions: [
    {
      id: 'q1',
      question_index: 1,
      question_text: 'Bạn hãy giới thiệu về bản thân?',
      answer_text: 'Tôi là kỹ sư phần mềm',
      score: 4,
      answer_summary: 'Ứng viên giới thiệu ngắn gọn.',
      feedback: { weaknesses: ['Thiếu chi tiết dự án.'] },
      semantic_match: { hr_notes: 'Giải thích còn mơ hồ.' },
    },
  ],
});

const fake = vi.fn(async (texts: string[]) => texts.map((t) => `EN(${t})`));

describe('needsTranslation', () => {
  it('detects Vietnamese for an English viewer only', () => {
    expect(needsTranslation('Ứng viên trình bày rõ ràng', 'en')).toBe(true);
    expect(needsTranslation('The candidate explained clearly', 'en')).toBe(false);
  });
  it('detects English for a Vietnamese viewer only', () => {
    expect(needsTranslation('The candidate explained it clearly', 'vi')).toBe(true);
    expect(needsTranslation('Ứng viên trình bày rõ ràng', 'vi')).toBe(false);
    expect(needsTranslation('Node.js', 'vi')).toBe(false);
  });
});

describe('translateSessionReport', () => {
  it('translates AI analysis, keeps questions/answers and the review flag', async () => {
    fake.mockClear();
    const input = session();
    const out = await translateSessionReport(input, 'en', fake);
    expect(out.summary?.summaryText).toBe('EN(Ứng viên trình bày rõ ràng.)\n[needs_human_review]');
    expect(out.summary?.strengths).toEqual(['EN(Có 5 năm kinh nghiệm backend.)', 'Clear structure and examples']);
    expect(out.questions[0].answer_summary).toBe('EN(Ứng viên giới thiệu ngắn gọn.)');
    expect(out.questions[0].feedback?.weaknesses).toEqual(['EN(Thiếu chi tiết dự án.)']);
    expect(out.questions[0].semantic_match?.hr_notes).toBe('EN(Giải thích còn mơ hồ.)');
    expect(out.questions[0].question_text).toBe(input.questions[0].question_text);
    expect(out.questions[0].answer_text).toBe('Tôi là kỹ sư phần mềm');
    // the input is never mutated
    expect(input.summary?.strengths).toEqual(['Có 5 năm kinh nghiệm backend.', 'Clear structure and examples']);
  });

  it('sends each distinct text once', async () => {
    fake.mockClear();
    const input = session();
    input.questions.push({ ...input.questions[0], id: 'q2', question_index: 2 });
    await translateSessionReport(input, 'en', fake);
    const sent = fake.mock.calls[0][0];
    expect(new Set(sent).size).toBe(sent.length);
  });

  it('returns the original session without calling the API when nothing needs it', async () => {
    fake.mockClear();
    const input = session();
    input.summary = { ...input.summary, strengths: ['Có 5 năm kinh nghiệm backend.'] };
    const out = await translateSessionReport(input, 'vi', fake);
    expect(out).toBe(input);
    expect(fake).not.toHaveBeenCalled();
  });

  it('falls back to the original session when translation fails', async () => {
    const input = session();
    const out = await translateSessionReport(input, 'en', async () => {
      throw new Error('down');
    });
    expect(out).toBe(input);
  });
});
