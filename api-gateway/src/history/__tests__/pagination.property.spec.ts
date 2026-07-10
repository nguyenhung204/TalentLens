import * as fc from 'fast-check';
import { HistoryService } from '../history.service';
import type { InterviewSessionSummary } from '../interfaces';

/**
 * Property 11: Pagination Correctness
 *
 * For any dataset of N interview sessions and pagination parameters (page, pageSize),
 * the returned page SHALL contain exactly min(pageSize, max(0, N - offset)) items
 * where offset = (page - 1) * pageSize, and the items SHALL be ordered consistently
 * (by creation date descending). The total count SHALL equal N.
 *
 * **Validates: Requirements 6.3**
 */
describe('Property 11: Pagination Correctness', () => {
  let service: HistoryService;
  let mockPool: { query: jest.Mock };

  beforeEach(() => {
    mockPool = { query: jest.fn() };
    service = new HistoryService(mockPool as any);
  });

  // Arbitrary for generating a dataset of N interview session summaries
  // ordered by created_at descending (as the DB would return them)
  const sessionDatasetArb = (n: number): fc.Arbitrary<InterviewSessionSummary[]> =>
    fc
      .array(
        fc.record({
          id: fc.uuid(),
          job_description_id: fc.uuid(),
          cv_document_id: fc.option(fc.uuid(), { nil: null }),
          status: fc.constantFrom('created', 'in_progress', 'completed'),
          started_at: fc.option(fc.date(), { nil: null }),
          completed_at: fc.option(fc.date(), { nil: null }),
          duration_seconds: fc.option(fc.integer({ min: 0, max: 7200 }), { nil: null }),
          overall_score: fc.option(fc.double({ min: 0, max: 10, noNaN: true }), { nil: null }),
          created_at: fc.date({ min: new Date('2020-01-01'), max: new Date('2025-12-31') }),
        }),
        { minLength: n, maxLength: n },
      )
      .map((items) =>
        // Sort by created_at descending (simulating ORDER BY created_at DESC)
        [...items].sort(
          (a, b) => b.created_at.getTime() - a.created_at.getTime(),
        ),
      );

  // Arbitrary for total number of records (N)
  const totalRecordsArb = fc.integer({ min: 0, max: 100 });

  // Arbitrary for page number (must be >= 1)
  const pageArb = fc.integer({ min: 1, max: 20 });

  // Arbitrary for page size (must be >= 1)
  const pageSizeArb = fc.integer({ min: 1, max: 50 });

  it('should return exactly min(pageSize, max(0, N - offset)) items for any dataset and pagination params', async () => {
    await fc.assert(
      fc.asyncProperty(
        totalRecordsArb,
        pageArb,
        pageSizeArb,
        fc.uuid(),
        async (totalRecords, page, pageSize, userId) => {
          mockPool.query.mockReset();
          const offset = (page - 1) * pageSize;
          const expectedItemCount = Math.min(pageSize, Math.max(0, totalRecords - offset));

          // Generate a mock dataset of the appropriate slice
          const allItems: InterviewSessionSummary[] = Array.from(
            { length: totalRecords },
            (_, i) => ({
              id: `session-${i}`,
              job_description_id: `jd-${i}`,
              cv_document_id: null,
              status: 'completed',
              started_at: null,
              completed_at: null,
              duration_seconds: null,
              overall_score: null,
              created_at: new Date(Date.now() - i * 1000), // descending order
            }),
          );

          // Simulate what the DB would return for this page
          const pageItems = allItems.slice(offset, offset + pageSize);

          mockPool.query
            .mockResolvedValueOnce({ rows: [{ total: String(totalRecords) }] })
            .mockResolvedValueOnce({ rows: pageItems });

          const result = await service.getHistory(userId, page, pageSize);
          expect(result.items.length).toBe(expectedItemCount);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('should always return total equal to N for any dataset size', async () => {
    await fc.assert(
      fc.asyncProperty(
        totalRecordsArb,
        pageArb,
        pageSizeArb,
        fc.uuid(),
        async (totalRecords, page, pageSize, userId) => {
          mockPool.query.mockReset();
          mockPool.query
            .mockResolvedValueOnce({ rows: [{ total: String(totalRecords) }] })
            .mockResolvedValueOnce({ rows: [] });

          const result = await service.getHistory(userId, page, pageSize);
          expect(result.total).toBe(totalRecords);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('should always return totalPages equal to ceil(N / pageSize)', async () => {
    await fc.assert(
      fc.asyncProperty(
        totalRecordsArb,
        pageArb,
        pageSizeArb,
        fc.uuid(),
        async (totalRecords, page, pageSize, userId) => {
          mockPool.query.mockReset();
          const expectedTotalPages = Math.ceil(totalRecords / pageSize);

          mockPool.query
            .mockResolvedValueOnce({ rows: [{ total: String(totalRecords) }] })
            .mockResolvedValueOnce({ rows: [] });

          const result = await service.getHistory(userId, page, pageSize);
          expect(result.totalPages).toBe(expectedTotalPages);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('should return items ordered by creation date descending for any generated dataset', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 50 }),
        fc.uuid(),
        async (n, userId) => {
          mockPool.query.mockReset();
          // Generate n items with distinct dates, sorted descending
          const items: InterviewSessionSummary[] = Array.from(
            { length: n },
            (_, i) => ({
              id: `session-${i}`,
              job_description_id: `jd-${i}`,
              cv_document_id: null,
              status: 'completed',
              started_at: null,
              completed_at: null,
              duration_seconds: null,
              overall_score: null,
              created_at: new Date(Date.now() - i * 60000), // each 1 minute apart, descending
            }),
          );

          mockPool.query
            .mockResolvedValueOnce({ rows: [{ total: String(n) }] })
            .mockResolvedValueOnce({ rows: items });

          const result = await service.getHistory(userId, 1, n);
          // Verify items are ordered by created_at descending
          for (let i = 1; i < result.items.length; i++) {
            const prev = new Date(result.items[i - 1].created_at).getTime();
            const curr = new Date(result.items[i].created_at).getTime();
            expect(prev).toBeGreaterThanOrEqual(curr);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('should pass correct LIMIT and OFFSET to the database query for any page/pageSize', async () => {
    await fc.assert(
      fc.asyncProperty(
        pageArb,
        pageSizeArb,
        fc.uuid(),
        async (page, pageSize, userId) => {
          mockPool.query.mockReset();
          const expectedOffset = (page - 1) * pageSize;

          mockPool.query
            .mockResolvedValueOnce({ rows: [{ total: '0' }] })
            .mockResolvedValueOnce({ rows: [] });

          await service.getHistory(userId, page, pageSize);
          // The second call should pass [userId, pageSize, offset]
          const secondCallArgs = mockPool.query.mock.calls[1];
          expect(secondCallArgs[1]).toEqual([userId, pageSize, expectedOffset]);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('should return page and pageSize in the response matching the input params', async () => {
    await fc.assert(
      fc.asyncProperty(
        pageArb,
        pageSizeArb,
        fc.uuid(),
        async (page, pageSize, userId) => {
          mockPool.query.mockReset();
          mockPool.query
            .mockResolvedValueOnce({ rows: [{ total: '10' }] })
            .mockResolvedValueOnce({ rows: [] });

          const result = await service.getHistory(userId, page, pageSize);
          expect(result.page).toBe(page);
          expect(result.pageSize).toBe(pageSize);
        },
      ),
      { numRuns: 200 },
    );
  });
});
