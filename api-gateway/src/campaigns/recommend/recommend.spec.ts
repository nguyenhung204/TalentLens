import {
  assignFacet,
  buildDualCoverage,
  coveragePercent,
  diversifyQuestions,
  flattenCompetencies,
  extractJobProfile,
  mapHrGroups,
  resolveFacetMix,
  runRecommendPipeline,
  scoreQuestions,
  type QuestionBankRow,
  type ScoredQuestion,
} from './index';

function row(
  partial: Partial<QuestionBankRow> & { id: string },
): QuestionBankRow {
  return {
    question_text_en: partial.question_text_en ?? 'Question',
    question_text_vi: partial.question_text_vi ?? null,
    expected_answer_en: null,
    expected_answer_vi: null,
    tags: partial.tags ?? [],
    category: partial.category ?? null,
    difficulty: partial.difficulty ?? 'intermediate',
    ...partial,
  };
}

describe('flattenCompetencies', () => {
  it('flattens skills object shape', () => {
    expect(
      flattenCompetencies({
        skills: ['React', 'TypeScript', { name: 'Docker' }],
      }),
    ).toEqual(['React', 'TypeScript', 'Docker']);
  });

  it('returns empty for null', () => {
    expect(flattenCompetencies(null)).toEqual([]);
  });
});

describe('extractJobProfile', () => {
  it('infers beginner and keywords', () => {
    const profile = extractJobProfile({
      title: 'Frontend Fresher',
      descriptionText: 'Work with React and TypeScript',
      competencies: { skills: ['React'] },
    });
    expect(profile.inferredLevel).toBe('beginner');
    expect(profile.competencies).toContain('React');
    expect(profile.keywords).toEqual(
      expect.arrayContaining(['React', 'TypeScript']),
    );
  });
});

describe('mapHrGroups', () => {
  it('prefers title over JD body', () => {
    expect(
      mapHrGroups({
        title: 'Backend Engineer',
        competencies: ['React'],
        descriptionText: 'Lots of React frontend work',
      }),
    ).toContain('backend');
  });

  it('maps fullstack title to backend+frontend first', () => {
    const groups = mapHrGroups({
      title: 'FULLSTACK DEVELOPER',
      competencies: [],
      descriptionText:
        'Node NestJS TypeScript Docker Kubernetes GCP Git GitLab CI MySQL',
    });
    expect(groups.slice(0, 2)).toEqual(
      expect.arrayContaining(['backend', 'frontend']),
    );
    expect(groups.indexOf('backend')).toBeLessThan(groups.indexOf('devops'));
  });
});

describe('fullstack JD should not flood with Git', () => {
  it('penalizes git deep-dives and caps git category', () => {
    const jd = `
Phát triển backend Node.js Express NestJS TypeScript.
RESTful API GraphQL. MySQL PostgreSQL MongoDB. microservices.
GIT, Google Cloud Platform, Docker Kubernetes GitLab CI. unit test.
`;
    const candidates: QuestionBankRow[] = [];
    for (let i = 0; i < 25; i++) {
      candidates.push(
        row({
          id: `git${i}`,
          tags: [
            'hr-group:devops',
            i % 2 === 0 ? 'workflow-branching' : 'merge-rebase',
          ],
          category: 'git',
          difficulty: 'advanced',
          question_text_en: `How does git rebase work in scenario ${i}?`,
        }),
      );
    }
    for (let i = 0; i < 10; i++) {
      candidates.push(
        row({
          id: `be${i}`,
          tags: ['hr-group:backend', 'nestjs', 'typescript'],
          category: 'nestjs',
          difficulty: 'intermediate',
          question_text_en: `Explain NestJS modules and TypeScript dependency injection ${i}`,
        }),
      );
    }
    candidates.push(
      row({
        id: 'db1',
        tags: ['hr-group:database', 'postgresql'],
        category: 'postgresql',
        question_text_en: 'How do you index PostgreSQL for high-write APIs?',
      }),
      row({
        id: 'arch1',
        tags: ['hr-group:architecture', 'facet:architecture'],
        category: 'architecture',
        question_text_en: 'How do you design microservices boundaries?',
      }),
      row({
        id: 'career1',
        tags: ['hr-group:career', 'facet:career'],
        category: 'career',
        question_text_en: 'Why do you want this fullstack role?',
      }),
    );

    const result = runRecommendPipeline({
      title: 'FULLSTACK DEVELOPER',
      descriptionText: jd,
      competencies: {
        skills: [
          'Node.js',
          'NestJS',
          'TypeScript',
          'PostgreSQL',
          'Docker',
          'GraphQL',
        ],
      },
      candidates,
      limit: 20,
    });

    const gitCount = result.recommended.filter(
      (q) => String(q.category).toLowerCase() === 'git',
    ).length;
    const nestCount = result.recommended.filter(
      (q) =>
        String(q.category).toLowerCase() === 'nestjs' ||
        (q.tags ?? []).some((t) => String(t).includes('nestjs')),
    ).length;

    expect(gitCount).toBeLessThanOrEqual(3);
    expect(nestCount).toBeGreaterThanOrEqual(3);
    expect(result.reason.jdGroups).toEqual(
      expect.arrayContaining(['backend', 'frontend']),
    );
  });
});

describe('assignFacet', () => {
  it('explicit facet tag wins over backend hr-group', () => {
    const result = assignFacet(
      row({
        id: '1',
        tags: ['hr-group:backend', 'facet:behavior'],
        question_text_en: 'Describe a production incident',
      }),
    );
    expect(result).toEqual({ facet: 'behavior', confidence: 'tag' });
  });

  it('maps hr-group:career only', () => {
    expect(assignFacet(row({ id: '2', tags: ['hr-group:career'] }))).toEqual({
      facet: 'career',
      confidence: 'hr-group',
    });
  });

  it('does not derive facet from tech hr-group', () => {
    const result = assignFacet(
      row({
        id: '3',
        tags: ['hr-group:backend'],
        question_text_en: 'Explain REST pagination',
        category: 'api',
      }),
    );
    expect(result.facet).toBe('technical');
    expect(result.confidence).toBe('default');
  });

  it('keyword path sets confidence keyword', () => {
    const result = assignFacet(
      row({
        id: '4',
        tags: [],
        question_text_en: 'Tell me about a time you resolved a team conflict',
      }),
    );
    expect(result).toEqual({ facet: 'behavior', confidence: 'keyword' });
  });
});

describe('coverage', () => {
  it('disables when competencies empty', () => {
    const coverage = buildDualCoverage([], [row({ id: 'a' })], []);
    expect(coverage.enabled).toBe(false);
    expect(coveragePercent(coverage, 0)).toBeNull();
  });

  it('separates candidate vs recommended gaps', () => {
    const pool = [
      row({
        id: 'r1',
        question_text_en: 'Explain React hooks',
        tags: ['react'],
      }),
      row({
        id: 'd1',
        question_text_en: 'Docker compose networking',
        tags: ['docker'],
      }),
    ];
    const recommended = [pool[0]];
    const coverage = buildDualCoverage(
      ['React', 'Docker', 'AWS'],
      pool,
      recommended,
    );
    expect(coverage.enabled).toBe(true);
    expect(coverage.candidate.matched).toEqual(
      expect.arrayContaining(['React', 'Docker']),
    );
    expect(coverage.candidate.missing).toContain('AWS');
    expect(coverage.recommended.matched).toContain('React');
    expect(coverage.recommended.missing).toEqual(
      expect.arrayContaining(['Docker', 'AWS']),
    );
    expect(coveragePercent(coverage, 3)).toBe(33);
  });
});

describe('facet mix + diversify', () => {
  it('scales mix and fills required career floor', () => {
    const mix = resolveFacetMix('beginner', 20);
    expect(mix.career).toBeGreaterThanOrEqual(3);
    expect(mix.technical).toBeGreaterThan(0);

    const scored: ScoredQuestion[] = [];
    for (let i = 0; i < 30; i++) {
      scored.push({
        ...row({
          id: `t${i}`,
          tags: ['hr-group:frontend', `topic-${i % 10}`],
          category: `cat-${i % 8}`,
          question_text_en: `React technical ${i}`,
        }),
        recommendation_score: 0.9 - i * 0.01,
        interview_facet: 'technical',
        facet_confidence: 'default',
      });
    }
    for (let i = 0; i < 8; i++) {
      scored.push({
        ...row({
          id: `c${i}`,
          tags: ['hr-group:career', 'facet:career'],
          category: 'career',
          question_text_en: `Career question ${i}`,
        }),
        recommendation_score: 0.5,
        interview_facet: 'career',
        facet_confidence: 'tag',
      });
    }
    for (let i = 0; i < 5; i++) {
      scored.push({
        ...row({
          id: `b${i}`,
          tags: ['facet:behavior'],
          category: 'soft-skills',
          question_text_en: `Behavior conflict ${i}`,
        }),
        recommendation_score: 0.4,
        interview_facet: 'behavior',
        facet_confidence: 'tag',
      });
    }

    const { selected } = diversifyQuestions(scored, 20, 'beginner');
    expect(selected).toHaveLength(20);
    expect(
      selected.filter((q) => q.interview_facet === 'career').length,
    ).toBeGreaterThanOrEqual(3);
    expect(
      selected.filter((q) => q.interview_facet === 'behavior').length,
    ).toBeGreaterThanOrEqual(1);
  });
});

describe('runRecommendPipeline', () => {
  it('returns sections with count/order and structured meta', () => {
    const candidates = [
      row({
        id: '1',
        tags: ['hr-group:frontend', 'facet:career'],
        question_text_en: 'Why frontend?',
        category: 'career',
      }),
      row({
        id: '2',
        tags: ['hr-group:frontend', 'react'],
        question_text_en: 'Explain React hooks and TypeScript generics',
        category: 'react',
      }),
      row({
        id: '3',
        tags: ['facet:behavior'],
        question_text_en: 'Tell me about a time you resolved conflict',
        category: 'soft-skills',
      }),
    ];
    const result = runRecommendPipeline({
      title: 'Frontend Engineer',
      descriptionText: 'React TypeScript',
      competencies: { skills: ['React', 'TypeScript', 'AWS'] },
      candidates,
      limit: 3,
    });

    expect(result.meta.algorithm).toBe('rule-based-v1');
    expect(result.meta.totalCandidates).toBe(3);
    expect(result.meta.totalRecommended).toBe(result.recommended.length);
    expect(result.coverage.enabled).toBe(true);
    expect(result.sections.every((s) => s.count === s.items.length)).toBe(true);
    const orders = result.sections.map((s) => s.order);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    expect(result.reason.jdGroups).toContain('frontend');
  });

  it('pipeline over small pool stays within the unit-test performance budget', () => {
    const candidates: QuestionBankRow[] = Array.from({ length: 300 }, (_, i) =>
      row({
        id: `q${i}`,
        tags: [
          i % 5 === 0 ? 'hr-group:career' : 'hr-group:backend',
          i % 7 === 0 ? 'facet:behavior' : 'node',
        ],
        category: `cat-${i % 20}`,
        difficulty: i % 3 === 0 ? 'beginner' : 'intermediate',
        question_text_en: `Node.js Kafka Docker question ${i}`,
      }),
    );
    const start = Date.now();
    const result = runRecommendPipeline({
      title: 'Senior Backend Engineer',
      descriptionText: 'Node.js Kafka Docker AWS',
      competencies: ['Node.js', 'Kafka', 'Docker', 'AWS'],
      candidates,
      limit: 20,
    });
    const elapsed = Date.now() - start;
    expect(result.recommended.length).toBeLessThanOrEqual(20);
    // This is a synchronous 300-row unit fixture, not a request latency SLO.
    // Keep enough headroom for shared CI/Jest CPU contention while still
    // catching accidental quadratic regressions.
    expect(elapsed).toBeLessThan(250);
  });
});

describe('scoreQuestions', () => {
  it('boosts competency matches', () => {
    const profile = extractJobProfile({
      title: 'Backend',
      descriptionText: '',
      competencies: ['Kafka'],
    });
    const scored = scoreQuestions(
      [
        row({
          id: 'hit',
          question_text_en: 'How does Kafka partitioning work?',
        }),
        row({ id: 'miss', question_text_en: 'What is CSS flexbox?' }),
      ],
      profile,
      ['backend'],
    );
    const hit = scored.find((s) => s.id === 'hit')!;
    const miss = scored.find((s) => s.id === 'miss')!;
    expect(hit.recommendation_score).toBeGreaterThan(miss.recommendation_score);
  });
});
