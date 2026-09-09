import { GoneException } from '@nestjs/common';
import { InvitesService } from './invites.service';

describe('InvitesService.generate', () => {
  it('rejects an expired campaign before reading questions or inserting an invite', async () => {
    const db = {
      query: jest.fn().mockResolvedValue({
        rows: [
          {
            status: 'published',
            expires_at: new Date(Date.now() - 1_000),
          },
        ],
      }),
    };
    const service = new InvitesService(
      db as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.generate('user-1', {
        campaign_id: 'campaign-1',
        candidate_id: 'candidate-1',
      }),
    ).rejects.toBeInstanceOf(GoneException);
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(String(db.query.mock.calls[0][0])).toContain('FROM campaigns c');
  });

  it('keeps an atomic expiration check in the invite insert', async () => {
    const db = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM campaigns c')) {
          return {
            rows: [
              {
                status: 'published',
                expires_at: new Date(Date.now() + 60_000),
              },
            ],
          };
        }
        if (sql.includes('FROM campaign_questions')) {
          return {
            rows: [
              {
                question_text: 'Question?',
                expected_answer: 'Answer',
                language: 'en',
                source: 'hr',
                sort_order: 0,
                question_bank_item_id: null,
              },
            ],
          };
        }
        if (sql.includes('INSERT INTO invites')) {
          return {
            rows: [
              { token: 'token', expires_at: new Date(Date.now() + 60_000) },
            ],
          };
        }
        return { rows: [] };
      }),
    };
    const service = new InvitesService(
      db as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await service.generate('user-1', {
      campaign_id: 'campaign-1',
      candidate_id: 'candidate-1',
    });

    const insertSql = String(
      db.query.mock.calls.find(([sql]) =>
        String(sql).includes('INSERT INTO invites'),
      )?.[0],
    );
    expect(insertSql).toContain(
      '(c.expires_at IS NULL OR c.expires_at > NOW())',
    );
  });
});
