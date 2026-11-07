import { describe, expect, it } from 'vitest';
import { readAnswerDetail, splitHrNotes } from '@/lib/report-model/transcript';
import type { QAEntry } from '@/types/report';

const NOTES = [
  'Definition correct; static dispatch not mentioned.',
  '[evidence] add new methods to existing classes',
  '[evidence] without inheriting (Q3)',
  '[follow_up] What happens if a member has the same signature?',
  'Supplemented in Q3: “x”',
].join('\n');

describe('answer depth markers', () => {
  it('splits evidence quotes and the follow-up out of hr_notes', () => {
    const parsed = splitHrNotes(NOTES);
    expect(parsed.evidence).toEqual([
      'add new methods to existing classes',
      'without inheriting (Q3)',
    ]);
    expect(parsed.followUp).toBe('What happens if a member has the same signature?');
    expect(parsed.notes).toBe(
      'Definition correct; static dispatch not mentioned.\nSupplemented in Q3: “x”',
    );
  });

  it('exposes them on the answer detail, with the legacy follow-up as fallback', () => {
    const qa = {
      semantic_match: { matched_concepts: ['a'], missing_concepts: ['b'], hr_notes: NOTES },
      feedback: {},
    } as unknown as QAEntry;
    const detail = readAnswerDetail(qa);
    expect(detail.evidence).toHaveLength(2);
    expect(detail.followUp).toContain('same signature');
    expect(detail.hrNotes).not.toContain('[evidence]');

    const legacy = readAnswerDetail({
      semantic_match: { hr_notes: 'plain' },
      feedback: { followUpSuggestion: 'Why?' },
    } as unknown as QAEntry);
    expect(legacy.followUp).toBe('Why?');
    expect(legacy.evidence).toEqual([]);
  });
});
