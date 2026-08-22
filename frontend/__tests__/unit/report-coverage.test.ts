import { describe, expect, it } from 'vitest';
import {
  coverageForQuestion,
  coverageTone,
  readCoverageItems,
} from '@/lib/report-model';
import type { SessionDetail } from '@/types/report';

describe('readCoverageItems', () => {
  it('reads coverage_json.items and maps statuses', () => {
    const session = {
      coverage_json: {
        overall_score: 7,
        items: [
          {
            concept: 'polymorphism',
            status: 'covered',
            quote: 'I used polymorphism',
            source_question_index: 4,
            assigned_question_index: 1,
            start_ms: 1200,
          },
          {
            concept: 'REST',
            status: 'vague',
            assigned_question_index: 2,
            source_question_index: 2,
          },
        ],
      },
      summary: null,
    } as Pick<SessionDetail, 'coverage_json' | 'summary'>;

    const items = readCoverageItems(session);
    expect(items).toHaveLength(2);
    expect(items[0].concept).toBe('polymorphism');
    expect(items[0].status).toBe('covered');
    expect(items[0].source_question_index).toBe(4);
    expect(coverageTone(items[0].status)).toBe('good');
    expect(coverageTone(items[1].status)).toBe('fair');
    expect(coverageForQuestion(items, 4)).toHaveLength(1);
    expect(coverageForQuestion(items, 1)).toHaveLength(1);
  });

  it('falls back to summary.coverage', () => {
    const items = readCoverageItems({
      coverage_json: null,
      summary: {
        coverage: [{ concept: 'Docker', status: 'missing' }],
      },
    });
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe('missing');
    expect(coverageTone(items[0].status)).toBe('poor');
  });
});
