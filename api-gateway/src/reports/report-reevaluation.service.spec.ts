import { BadRequestException, ConflictException } from '@nestjs/common';
import { ReportReEvaluationService } from './report-reevaluation.service';
import type {
  EvaluateSessionRequest,
  EvaluateSessionResponse,
} from '../grpc-client/ai-call.types';

type QueryCall = { sql: string; params: unknown[] };

const RESPONSE: EvaluateSessionResponse = {
  overallScore: 7.5,
  performanceRating: 'good',
  summaryText: 'Solid answers',
  strengths: ['clear'],
  areasForImprovement: [],
  recommendations: [],
  coverage: [
    {
      concept: 'hooks',
      status: 'covered',
      quote: 'React hooks',
      sourceQuestionIndex: 1,
      assignedQuestionIndex: 1,
      startMs: '0',
      endMs: '0',
    },
  ],
  perQuestion: [
    {
      questionIndex: 1,
      questionId: 'hr-q-1',
      score: 8,
      answerSummary: 'Knows hooks',
      expectedAnswerFit: 'Strong match',
      semanticMatch: {
        matchedConcepts: ['hooks'],
        missingConcepts: [],
        hrNotes: '',
      },
      strengths: ['clear'],
      weaknesses: [],
      improvementSuggestions: [],
    },
  ],
};

function makeHarness(
  options: {
    status?: string;
    running?: boolean;
    uniqueViolation?: boolean;
    evaluate?: () => Promise<EvaluateSessionResponse>;
    qaRows?: Array<Record<string, unknown>>;
  } = {},
) {
  const txCalls: QueryCall[] = [];
  const client = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      txCalls.push({ sql, params });
      if (sql.startsWith('SELECT 1 FROM evaluation_runs')) {
        return { rowCount: options.running ? 1 : 0, rows: [] };
      }
      if (sql.includes('INSERT INTO evaluation_runs')) {
        if (options.uniqueViolation) {
          throw Object.assign(new Error('duplicate key'), { code: '23505' });
        }
        return {
          rowCount: 1,
          rows: [{ id: 'run-1', started_at: new Date('2026-10-18T10:00:00Z') }],
        };
      }
      return { rowCount: 1, rows: [] };
    }),
  };
  const tx = {
    execute: jest.fn(async (work: (c: typeof client) => unknown) =>
      work(client),
    ),
  };
  const db = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM interview_qa')) {
        return {
          rows: options.qaRows ?? [
            {
              question_index: 1,
              question_text: 'Explain hooks',
              answer_text: 'Corrected: I use React hooks',
              expected_concepts: ['hooks'],
              feedback: {},
              corrected: true,
            },
          ],
        };
      }
      if (sql.includes('campaign_questions')) {
        return {
          rows: [
            { expected_answer: 'campaign answer 1' },
            { expected_answer: 'campaign answer 2' },
          ],
        };
      }
      if (sql.includes('FROM interview_sessions s')) {
        return {
          rows: [
            {
              language_preference: 'vi',
              description_text: 'Frontend JD',
              questions_snapshot: [{ expected_answer: 'Hooks manage state' }],
            },
          ],
        };
      }
      return { rows: [] };
    }),
  };
  const access = {
    load: jest.fn(async () => ({
      sessionId: 's1',
      organizationId: 'org-1',
      status: options.status ?? 'completed',
      pipStatus: 'ready',
    })),
  };
  const evaluator = {
    callEvaluateSession: jest.fn(options.evaluate ?? (async () => RESPONSE)),
  };
  const service = new ReportReEvaluationService(
    db as never,
    tx as never,
    access as never,
    evaluator as never,
  );
  return { service, txCalls, evaluator };
}

describe('ReportReEvaluationService', () => {
  it('starts a run, evaluates the corrected transcript and persists scores', async () => {
    const h = makeHarness();
    const started = await h.service.request('user-1', 's1');
    expect(started).toMatchObject({ run_id: 'run-1', status: 'running' });
    await h.service.waitForRun('run-1');

    const request = (
      h.evaluator.callEvaluateSession.mock.calls[0] as unknown[]
    )[0] as EvaluateSessionRequest;
    expect(request.turns[0].answerText).toBe('Corrected: I use React hooks');
    expect(request.languagePreference).toBe('vi');
    expect(request.jobDescriptionText).toBe('Frontend JD');

    const qaUpdate = h.txCalls.find((c) =>
      c.sql.includes('UPDATE interview_qa'),
    );
    expect(qaUpdate?.params.slice(0, 3)).toEqual(['s1', 1, 8]);
    expect(qaUpdate?.params[5]).toBe('strong_match');
    // Feedback is merged, not replaced (keeps feedback.stt and friends).
    expect(qaUpdate?.sql).toContain(
      "COALESCE(feedback, '{}'::jsonb) || $4::jsonb",
    );

    const sessionUpdate = h.txCalls.find((c) =>
      c.sql.includes('UPDATE interview_sessions'),
    );
    expect(sessionUpdate?.params[1]).toBe(7.5);
    expect(JSON.parse(String(sessionUpdate?.params[3]))).toMatchObject({
      items: [{ concept: 'hooks' }],
    });

    const actions = h.txCalls
      .filter((c) => c.sql.includes('INSERT INTO audit_logs'))
      .map((c) => c.params[2]);
    expect(actions).toEqual([
      're_evaluation_requested',
      're_evaluation_completed',
    ]);
    expect(
      h.txCalls.some(
        (c) =>
          c.sql.includes("SET status = 'completed'") && c.params[0] === 'run-1',
      ),
    ).toBe(true);
  });

  it('sends the closeout input: stored question id, exchanges, skipped questions, expected answers', async () => {
    const h = makeHarness({
      qaRows: [
        {
          question_index: 2,
          question_text: 'Explain effects',
          answer_text: '',
          expected_concepts: [],
          feedback: { evaluation_input: { questionId: 'q-bank-2' } },
          corrected: false,
        },
        {
          question_index: 1,
          question_text: 'Explain hooks',
          answer_text: 'I use React hooks.\nuseEffect cleans up.',
          expected_concepts: ['hooks'],
          feedback: {
            evaluation_input: {
              questionId: 'q-bank-1',
              exchanges: [
                { kind: 'main', answer: 'I use React hooks.' },
                {
                  kind: 'follow_up',
                  prompt: 'What about cleanup?',
                  answer: 'useEffect cleans up.',
                },
              ],
            },
            stt: { segments: [{ text: 'useEffect', lowConfidence: true }] },
          },
          corrected: false,
        },
      ],
    });
    await h.service.request('user-1', 's1');
    await h.service.waitForRun('run-1');
    const request = (
      h.evaluator.callEvaluateSession.mock.calls[0] as unknown[]
    )[0] as EvaluateSessionRequest;
    expect(request.turns).toEqual([
      {
        questionIndex: 1,
        questionId: 'q-bank-1',
        questionText: 'Explain hooks',
        answerText: 'I use React hooks.\nuseEffect cleans up.',
        expectedConcepts: ['hooks'],
        // Invite snapshot wins over the campaign list; never an empty string.
        expectedAnswer: 'Hooks manage state',
        exchanges: [
          { kind: 'main', prompt: '', answer: 'I use React hooks.' },
          {
            kind: 'follow_up',
            prompt: 'What about cleanup?',
            answer: 'useEffect cleans up.',
          },
        ],
        lowConfidenceSegments: ['useEffect'],
        answerCorrected: false,
      },
      {
        questionIndex: 2,
        questionId: 'q-bank-2',
        questionText: 'Explain effects',
        answerText: '',
        expectedConcepts: [],
        expectedAnswer: 'campaign answer 2',
        exchanges: [],
        lowConfidenceSegments: [],
        answerCorrected: false,
      },
    ]);
  });

  it('fails the run when no question has an answer', async () => {
    const h = makeHarness({
      qaRows: [
        {
          question_index: 1,
          question_text: 'Q',
          answer_text: '',
          expected_concepts: [],
          feedback: {},
          corrected: false,
        },
      ],
    });
    await h.service.request('user-1', 's1');
    await h.service.waitForRun('run-1');
    expect(h.evaluator.callEvaluateSession).not.toHaveBeenCalled();
  });

  it('returns 409 while a run is already in progress', async () => {
    const h = makeHarness({ running: true });
    await expect(h.service.request('user-1', 's1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(h.evaluator.callEvaluateSession).not.toHaveBeenCalled();
  });

  it('maps a concurrent insert (unique index) to 409', async () => {
    const h = makeHarness({ uniqueViolation: true });
    await expect(h.service.request('user-1', 's1')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('fails stale runs before checking for a running one', async () => {
    const h = makeHarness();
    await h.service.request('user-1', 's1');
    await h.service.waitForRun('run-1');
    const first = h.txCalls[0];
    expect(first.sql).toContain("SET status = 'failed'");
    expect(first.sql).toContain('started_at < NOW()');
  });

  it('rejects sessions that are not finished', async () => {
    const h = makeHarness({ status: 'in_progress' });
    await expect(h.service.request('user-1', 's1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('marks the run failed (and audits) when the AI call fails', async () => {
    const h = makeHarness({
      evaluate: async () => {
        throw new Error('DEADLINE_EXCEEDED');
      },
    });
    await h.service.request('user-1', 's1');
    await h.service.waitForRun('run-1');
    const failed = h.txCalls.find((c) =>
      c.sql.includes(
        "SET status = 'failed', completed_at = NOW(), error_message = $2",
      ),
    );
    expect(failed?.params).toEqual(['run-1', 'DEADLINE_EXCEEDED']);
    const actions = h.txCalls
      .filter((c) => c.sql.includes('INSERT INTO audit_logs'))
      .map((c) => c.params[2]);
    expect(actions).toContain('re_evaluation_failed');
    expect(h.txCalls.some((c) => c.sql.includes('UPDATE interview_qa'))).toBe(
      false,
    );
  });
});
