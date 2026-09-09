import { describe, expect, it } from 'vitest';
import {
  extractHrGroup,
  hrGroupTag,
  isHrGroup,
} from '@/lib/question-bank';
import { buildQuestionBankQuery } from '@/features/question-bank/api';

describe('question-bank taxonomy helpers', () => {
  it('builds hr-group tags', () => {
    expect(hrGroupTag('frontend')).toBe('hr-group:frontend');
  });

  it('extracts hr-group from tags', () => {
    expect(
      extractHrGroup(['react', 'hr-group:backend', 'source:luyenphongvan.online']),
    ).toBe('backend');
    expect(extractHrGroup(['react'])).toBeNull();
    expect(extractHrGroup(null)).toBeNull();
  });

  it('validates known hr groups', () => {
    expect(isHrGroup('frontend')).toBe(true);
    expect(isHrGroup('unknown')).toBe(false);
  });

  it('builds list query with filters and pagination', () => {
    const qs = buildQuestionBankQuery({
      scope: 'system',
      search: 'hooks',
      category: 'React',
      difficulty: 'beginner',
      hrGroup: 'frontend',
      page: 2,
      pageSize: 25,
    });
    const params = new URLSearchParams(qs);
    expect(params.get('scope')).toBe('system');
    expect(params.get('search')).toBe('hooks');
    expect(params.get('category')).toBe('React');
    expect(params.get('difficulty')).toBe('beginner');
    expect(params.get('hr_group')).toBe('frontend');
    expect(params.get('page')).toBe('2');
    expect(params.get('page_size')).toBe('25');
  });
});
