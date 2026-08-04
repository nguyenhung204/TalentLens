import { describe, it, expect } from 'vitest';
import {
  findEvidenceRange,
  normalizeEvidenceNeedle,
  splitHighlightSegments,
} from '@/lib/cv-highlight';

describe('cv-highlight evidence focus', () => {
  const bullet =
    'Developed and maintained 40+ RESTful APIs using NestJS and MongoDB, supporting complex pricing.';

  it('finds full evidence quote in CV text', () => {
    const quote = '40+ RESTful APIs using NestJS and MongoDB';
    const range = findEvidenceRange(bullet, quote);
    expect(range).not.toBeNull();
    expect(bullet.slice(range!.start, range!.end)).toContain('NestJS');
  });

  it('marks evidence span as active evidence hit', () => {
    const segs = splitHighlightSegments(
      bullet,
      ['NestJS', 'MongoDB'],
      'NestJS',
      'using NestJS and MongoDB',
    );
    const evidence = segs.find((s) => s.evidence);
    expect(evidence).toBeDefined();
    expect(evidence!.active).toBe(true);
    expect(evidence!.text.toLowerCase()).toContain('nestjs');
  });

  it('strips ellipsis from evidence needles', () => {
    expect(normalizeEvidenceNeedle('…using NestJS…')).toBe('using NestJS');
  });
});
