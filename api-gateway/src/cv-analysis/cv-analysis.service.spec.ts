import { Test, TestingModule } from '@nestjs/testing';
import { CvAnalysisService } from './cv-analysis.service';
import { OutboxService } from '../outbox/outbox.service';
import { CvRepository, DatabaseService } from '../database';
import { HrEventsGateway } from '../realtime/hr-events.gateway';

describe('CvAnalysisService JD match cache', () => {
  let service: CvAnalysisService;

  const mockDb = {
    query: jest.fn(),
    getClient: jest.fn(),
  };

  const mockOutboxService = {
    publishEvent: jest.fn(),
  };

  const mockCvRepo = {
    getOwner: jest.fn(),
    findJdMatchResult: jest.fn(),
  };

  const mockHrEventsGateway = {
    emitCvAnalysisProgress: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CvAnalysisService,
        { provide: DatabaseService, useValue: mockDb },
        { provide: CvRepository, useValue: mockCvRepo },
        { provide: OutboxService, useValue: mockOutboxService },
        { provide: HrEventsGateway, useValue: mockHrEventsGateway },
      ],
    }).compile();

    service = module.get(CvAnalysisService);
    jest.clearAllMocks();
    mockCvRepo.getOwner.mockResolvedValue('user-1');
  });

  describe('getJdMatchResult', () => {
    const userId = 'user-1';
    const fileId = 'file-1';

    it('returns null when no row exists', async () => {
      mockCvRepo.findJdMatchResult.mockResolvedValue(null);

      await expect(
        service.getJdMatchResult(userId, fileId),
      ).resolves.toBeNull();
    });

    it('merges language column onto match_result payload', async () => {
      mockCvRepo.findJdMatchResult.mockResolvedValue({
        overall_score: { score: 72 },
        summary_verdict: 'Solid fit',
        language: 'vi',
      });

      const result = await service.getJdMatchResult(userId, fileId);

      expect(result).toEqual({
        overall_score: { score: 72 },
        summary_verdict: 'Solid fit',
        language: 'vi',
      });
      expect(mockCvRepo.getOwner).toHaveBeenCalledWith(fileId);
      expect(mockCvRepo.findJdMatchResult).toHaveBeenCalledWith(fileId, userId);
    });
  });
});
