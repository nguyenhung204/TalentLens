import { CvRepository } from './cv.repository';
import { DatabaseService } from '../database.service';

describe('CvRepository listing', () => {
  const query = jest.fn();
  const repository = new CvRepository({ query } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
  });

  it('pages a user documents newest first with limit and offset as $2/$3', async () => {
    query.mockResolvedValue({ rows: [{ id: 'cv-1' }] });

    const rows = await repository.listByUser('user-1', 100, 0);

    expect(rows).toEqual([{ id: 'cv-1' }]);
    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('FROM cv_documents WHERE user_id = $1');
    expect(sql).toContain('LIMIT $2 OFFSET $3');
    expect(values).toEqual(['user-1', 100, 0]);
  });
});
