import { BadRequestException, ConflictException } from '@nestjs/common';
import { ReportReEvaluationService } from './report-reevaluation.service';
import type {
  EvaluateSessionRequest,
  EvaluateSessionResponse,
} from '../grpc-client/ai-call.types';

type Call = { op: string; args: unknown[] };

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
  const txCalls: Call[] = [];
  const record =
    <T>(op: string, result?: (...args: unknown[]) => T) =>
    (...args: unknown[]) => {
      txCalls.push({ op, args });
      return Promise.resolve(result ? result(...args) : undefined);
    };
  const client = {};
  const tx = {
    execute: jest.fn(async (work: (c: typeof client) => unknown) =>
      work(client),
    ),
  };
  const runs = {
    failRunningByIds: jest.fn(record('failRunningByIds')),
    failStaleRunning: jest.fn(record('failStaleRunning')),
    hasRunning: jest.fn(record('hasRunning', () => !!options.running)),
    insertReEvaluationRun: jest.fn(
      record('insertReEvaluationRun', () => {
        if (options.uniqueViolation) {
          throw Object.assign(new Error('duplicate key'), { code: '23505' });
        }
        return { id: 'run-1', started_at: new Date('2026-10-18T10:00:00Z') };
      }),
    ),
    markCompleted: jest.fn(record('markCompleted')),
    markFailed: jest.fn(record('markFailed')),
  };
  const results = {
    findQaForEvaluation: jest.fn(
      async () =>
        options.qaRows ?? [
          {
            question_index: 1,
            question_text: 'Explain hooks',
            answer_text: 'Corrected: I use React hooks',
            expected_concepts: ['hooks'],
            feedback: {},
            corrected: true,
          },
        ],
    ),
    findCampaignExpectedAnswers: jest.fn(async () => [
      'campaign answer 1',
      'campaign answer 2',
    ]),
    findSessionContext: jest.fn(async () => ({
      language_preference: 'vi',
      description_text: 'Frontend JD',
      questions_snapshot: [{ expected_answer: 'Hooks manage state' }],
    })),
    updateQuestionScore: jest.fn(record('updateQuestionScore')),
    upsertEvaluationResult: jest.fn(record('upsertEvaluationResult')),
    updateSessionScore: jest.fn(record('updateSessionScore')),
  };
  const auditLog = {
    insertSessionAudit: jest.fn(record('insertSessionAudit')),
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
    runs as never,
    results as never,
    auditLog as never,
    tx as never,
    access as never,
    evaluator as never,
  );
  const callsOf = (op: string) =>
    txCalls.filter((c) => c.op === op).map((c) => c.args);
  return { service, txCalls, callsOf, evaluator };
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

    const [, qaInput] = h.callsOf('updateQuestionScore')[0] as [
      unknown,
      Record<string, unknown>,
    ];
    expect([qaInput.sessionId, qaInput.questionIndex, qaInput.score]).toEqual([
      's1',
      1,
      8,
    ]);
    expect(qaInput.expectedAnswerFit).toBe('strong_match');

    const [, sessionInput] = h.callsOf('updateSessionScore')[0] as [
      unknown,
      { overallScore: number; coverageJson: string },
    ];
    expect(sessionInput.overallScore).toBe(7.5);
    expect(JSON.parse(String(sessionInput.coverageJson))).toMatchObject({
      items: [{ concept: 'hooks' }],
    });

    const actions = h
      .callsOf('insertSessionAudit')
      .map(([, input]) => (input as { action: string }).action);
    expect(actions).toEqual([
      're_evaluation_requested',
      're_evaluation_completed',
    ]);
    expect(h.callsOf('markCompleted')[0][1]).toBe('run-1');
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
    expect(h.txCalls[0].op).toBe('failStaleRunning');
    expect(h.txCalls[1].op).toBe('hasRunning');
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
    expect(h.callsOf('markFailed')[0].slice(1)).toEqual([
      'run-1',
      'DEADLINE_EXCEEDED',
    ]);
    const actions = h
      .callsOf('insertSessionAudit')
      .map(([, input]) => (input as { action: string }).action);
    expect(actions).toContain('re_evaluation_failed');
    expect(h.callsOf('updateQuestionScore')).toHaveLength(0);
  });
});
