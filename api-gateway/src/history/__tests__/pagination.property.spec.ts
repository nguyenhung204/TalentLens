import * as fc from 'fast-check';
import { HistoryService } from '../history.service';
import type { InterviewSessionSummary } from '../interfaces';

describe('Property: history pagination', () => {
  const sessions = {
    countByUser: jest.fn(),
    findByUser: jest.fn(),
  };
  const qa = { findBySession: jest.fn() };
  let service: HistoryService;

  beforeEach(() => {
    jest.resetAllMocks();
    service = new HistoryService(sessions as any, qa as any);
  });

  it('returns the expected page shape and delegates the calculated offset', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 50 }),
        fc.uuid(),
        async (total, page, pageSize, userId) => {
          const offset = (page - 1) * pageSize;
          const expectedCount = Math.min(pageSize, Math.max(0, total - offset));
          const rows: Partial<InterviewSessionSummary>[] = Array.from(
            { length: expectedCount },
            (_, index) => ({ id: `session-${index}` }),
          );
          sessions.countByUser.mockResolvedValueOnce(total);
          sessions.findByUser.mockResolvedValueOnce(rows);

          const result = await service.getHistory(userId, page, pageSize);

          expect(result.total).toBe(total);
          expect(result.totalPages).toBe(Math.ceil(total / pageSize));
          expect(result.items).toHaveLength(expectedCount);
          expect(sessions.findByUser).toHaveBeenLastCalledWith(
            userId,
            pageSize,
            offset,
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});
