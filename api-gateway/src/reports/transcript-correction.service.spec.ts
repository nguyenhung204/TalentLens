import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CorrectTranscriptDto, TRANSCRIPT_TEXT_MAX } from './dto';
import {
  TranscriptCorrectionService,
  needsReEvaluation,
  normalizeTranscriptText,
} from './transcript-correction.service';

type QueryCall = { sql: string; params: unknown[] };

function makeHarness(
  options: {
    previousText?: string | null;
    qaMissing?: boolean;
    accessError?: Error;
  } = {},
) {
  const txCalls: QueryCall[] = [];
  const client = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      txCalls.push({ sql, params });
      if (sql.includes('FROM interview_qa') && sql.includes('FOR UPDATE')) {
        return options.qaMissing
          ? { rowCount: 0, rows: [] }
          : {
              rowCount: 1,
              rows: [{ answer_text: options.previousText ?? 'old text' }],
            };
      }
      if (sql.includes('INSERT INTO transcript_corrections')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'corr-1',
              question_index: params[1],
              previous_text: params[2],
              corrected_text: params[3],
              reason: params[4],
              corrected_at: new Date('2026-10-18T10:00:00Z'),
              corrected_by: null,
            },
          ],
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
      if (sql.includes('FROM users'))
        return { rows: [{ email: 'hr@example.com' }] };
      return { rows: [] };
    }),
  };
  const access = {
    assertReportReady: jest.fn(async () => {
      if (options.accessError) throw options.accessError;
      return {
        sessionId: 's1',
        organizationId: 'org-1',
        status: 'completed',
        pipStatus: 'ready',
      };
    }),
    load: jest.fn(async () => ({
      sessionId: 's1',
      organizationId: 'org-1',
      status: 'completed',
      pipStatus: 'ready',
    })),
  };
  const service = new TranscriptCorrectionService(
    db as never,
    tx as never,
    access as never,
  );
  return { service, txCalls, access, tx };
}

describe('TranscriptCorrectionService.correctAnswer', () => {
  it('stores the original text, updates the answer, flags the session and audits without transcript text', async () => {
    const h = makeHarness({ previousText: 'I use react hooks' });
    const result = await h.service.correctAnswer('user-1', 's1', 2, {
      text: '  I use React   hooks daily ',
      reason: 'STT misheard',
    });

    expect(result.needs_re_evaluation).toBe(true);
    expect(result.correction).toMatchObject({
      previous_text: 'I use react hooks',
      corrected_text: 'I use React hooks daily',
      corrected_by: 'hr@example.com',
    });

    const sqls = h.txCalls.map((c) => c.sql);
    expect(
      sqls.some(
        (s) =>
          s.includes('UPDATE interview_qa') &&
          s.includes('answer_text_corrected_at'),
      ),
    ).toBe(true);
    expect(
      sqls.some((s) => s.includes('transcript_corrected_at = NOW()')),
    ).toBe(true);
    const audit = h.txCalls.find((c) =>
      c.sql.includes('INSERT INTO audit_logs'),
    );
    expect(audit).toBeDefined();
    expect(audit!.sql).toContain("'transcript_corrected'");
    const payload = JSON.parse(String(audit!.params[3])) as Record<
      string,
      unknown
    >;
    expect(payload).toMatchObject({
      correction_id: 'corr-1',
      question_index: 2,
      reason: 'STT misheard',
    });
    // No candidate speech in the audit log.
    expect(JSON.stringify(payload)).not.toContain('React');
  });

  it('rejects a missing reason and over-long text before touching the database', async () => {
    const h = makeHarness();
    await expect(
      h.service.correctAnswer('user-1', 's1', 1, { text: 'new', reason: ' ' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      h.service.correctAnswer('user-1', 's1', 1, {
        text: 'x'.repeat(TRANSCRIPT_TEXT_MAX + 1),
        reason: 'too long',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(h.access.assertReportReady).not.toHaveBeenCalled();
    expect(h.tx.execute).not.toHaveBeenCalled();
  });

  it('rejects an unchanged text', async () => {
    const h = makeHarness({ previousText: 'same text' });
    await expect(
      h.service.correctAnswer('user-1', 's1', 1, {
        text: 'same text',
        reason: 'no-op edit',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(
      h.txCalls.some((c) =>
        c.sql.includes('INSERT INTO transcript_corrections'),
      ),
    ).toBe(false);
  });

  it('404s for an unknown question', async () => {
    const h = makeHarness({ qaMissing: true });
    await expect(
      h.service.correctAnswer('user-1', 's1', 9, {
        text: 'x',
        reason: 'wrong',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('enforces HR access (non-member gets 404 from the access check)', async () => {
    const h = makeHarness({ accessError: new NotFoundException('forbidden') });
    await expect(
      h.service.correctAnswer('outsider', 's1', 1, {
        text: 'x',
        reason: 'edit it',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(h.tx.execute).not.toHaveBeenCalled();
  });
});

describe('CorrectTranscriptDto validation', () => {
  it('requires text and a reason of at least 3 characters', async () => {
    const bad = plainToInstance(CorrectTranscriptDto, {
      text: '',
      reason: 'no',
    });
    const errors = await validate(bad);
    expect(errors.map((e) => e.property).sort()).toEqual(['reason', 'text']);
    const good = plainToInstance(CorrectTranscriptDto, {
      text: 'ok',
      reason: 'misheard',
    });
    expect(await validate(good)).toHaveLength(0);
  });
});

describe('needsReEvaluation', () => {
  const at = (iso: string) => new Date(iso);
  it('is false without corrections', () => {
    expect(needsReEvaluation(null, null)).toBe(false);
  });
  it('is true until a completed run started after the correction', () => {
    expect(needsReEvaluation(at('2026-10-18T10:00:00Z'), null)).toBe(true);
    expect(
      needsReEvaluation(at('2026-10-18T10:00:00Z'), {
        status: 'running',
        started_at: at('2026-10-18T10:01:00Z'),
      }),
    ).toBe(true);
    expect(
      needsReEvaluation(at('2026-10-18T10:00:00Z'), {
        status: 'completed',
        started_at: at('2026-10-18T09:59:00Z'),
      }),
    ).toBe(true);
    expect(
      needsReEvaluation(at('2026-10-18T10:00:00Z'), {
        status: 'completed',
        started_at: at('2026-10-18T10:01:00Z'),
      }),
    ).toBe(false);
  });
});

describe('normalizeTranscriptText', () => {
  it('collapses spaces but keeps paragraph breaks', () => {
    expect(normalizeTranscriptText(' a  b\r\n\r\n\r\nc ')).toBe('a b\n\nc');
  });
});
