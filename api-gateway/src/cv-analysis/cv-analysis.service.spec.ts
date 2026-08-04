import { Test, TestingModule } from '@nestjs/testing';
import { CvAnalysisService } from './cv-analysis.service';
import { OutboxService } from '../outbox/outbox.service';
import { PG_POOL_CV_ANALYSIS } from './pg.provider';

describe('CvAnalysisService JD match cache', () => {
  let service: CvAnalysisService;

  const mockPool = {
    query: jest.fn(),
    connect: jest.fn(),
  };

  const mockOutboxService = {
    publishEvent: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CvAnalysisService,
        { provide: PG_POOL_CV_ANALYSIS, useValue: mockPool },
        { provide: OutboxService, useValue: mockOutboxService },
      ],
    }).compile();

    service = module.get(CvAnalysisService);
    jest.clearAllMocks();
  });

  describe('getJdMatchResult', () => {
    const userId = 'user-1';
    const fileId = 'file-1';

    it('returns null when no row exists', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ user_id: userId }] }) // ownership
        .mockResolvedValueOnce({ rows: [] });

      await expect(service.getJdMatchResult(userId, fileId)).resolves.toBeNull();
    });

    it('merges language column onto match_result payload', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ user_id: userId }] }) // ownership
        .mockResolvedValueOnce({
          rows: [
            {
              match_result: {
                overall_score: { score: 72 },
                summary_verdict: 'Solid fit',
              },
              mode: 'by_jd_text',
              language: 'vi',
              created_at: new Date(),
            },
          ],
        });

      const result = await service.getJdMatchResult(userId, fileId);

      expect(result).toEqual({
        overall_score: { score: 72 },
        summary_verdict: 'Solid fit',
        language: 'vi',
      });
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('language'),
        [fileId, userId],
      );
    });
  });
});
