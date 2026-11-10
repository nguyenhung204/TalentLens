import {
  buildCandidateWhere,
  buildMailWhere,
  buildReportWhere,
  escapeLike,
  INVITE_MAILED_SQL,
  INVITE_SENDABLE_SQL,
  MAIL_PROBLEM_SQL,
} from './hr-sql-fragments';

const NOW = new Date('2026-11-08T00:00:00Z');

describe('hr-sql-fragments', () => {
  it('escapeLike escapes backslash, % and _', () => {
    expect(escapeLike('50%_a\\b')).toBe('50\\%\\_a\\\\b');
    expect(escapeLike('🙂 Nguyễn')).toBe('🙂 Nguyễn');
  });

  it('candidate where: empty filter adds nothing and no values', () => {
    const values: unknown[] = ['org', NOW];
    expect(
      buildCandidateWhere(
        {
          q: null,
          stage: 'all',
          invite: null,
          mailed: 'all',
          fit: [],
          now: NOW,
        },
        values,
      ),
    ).toEqual([]);
    expect(values).toHaveLength(2);
  });

  it('candidate where: sendable + not_mailed + fit + q are parameterised', () => {
    const values: unknown[] = ['org', NOW];
    const where = buildCandidateWhere(
      {
        q: '50%',
        stage: 'interviewed',
        invite: 'sendable',
        mailed: 'not_mailed',
        fit: ['good', 'none'],
        now: NOW,
      },
      values,
    );
    expect(where).toContain(INVITE_SENDABLE_SQL);
    expect(where).toContain(`NOT ${INVITE_MAILED_SQL}`);
    expect(where.join(' ')).toContain('= ANY($3::text[])');
    expect(where.join(' ')).toContain('ls.overall_score IS NULL');
    expect(where.join(' ')).toContain(`ILIKE $4 ESCAPE '\\'`);
    expect(values).toEqual(['org', NOW, ['good'], '%50\\%%']);
  });

  it('mailed scope is ignored unless invite=sendable', () => {
    const values: unknown[] = ['org', NOW];
    const where = buildCandidateWhere(
      {
        q: null,
        stage: 'all',
        invite: 'pending',
        mailed: 'mailed',
        fit: [],
        now: NOW,
      },
      values,
    );
    expect(where).toHaveLength(1);
    expect(where.join(' ')).not.toContain('email_deliveries');
  });

  it('report where maps NONE tag, decision none and reeval', () => {
    const values: unknown[] = ['org'];
    const where = buildReportWhere(
      {
        q: null,
        integrityTag: 'NONE',
        decision: 'none',
        reeval: true,
        fit: [],
      },
      values,
    );
    expect(where[0]).toBe('integrity.integrity_tag IS NULL');
    expect(where[1]).toBe('decision.decision IS NULL');
    expect(where[2]).toContain('transcript_corrected_at');
    expect(values).toEqual(['org']);
  });

  it('mail where: problem uses the shared fragment; status is a parameter', () => {
    const v1: unknown[] = ['org'];
    expect(
      buildMailWhere({ status: 'problem', campaignId: null, q: null }, v1),
    ).toEqual([MAIL_PROBLEM_SQL]);
    const v2: unknown[] = ['org'];
    expect(
      buildMailWhere({ status: 'FAILED', campaignId: 'c1', q: null }, v2),
    ).toEqual(['d.status = $2', 'd.campaign_id = $3']);
    expect(v2).toEqual(['org', 'FAILED', 'c1']);
  });
});
