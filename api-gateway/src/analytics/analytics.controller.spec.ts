import { Test, TestingModule } from '@nestjs/testing';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { GranularityParam } from './dto';

// Mock the generated clients to avoid @grpc/grpc-js resolution issues
jest.mock('../../../generated/ts/ai_service', () => ({
  AIServiceClient: jest.fn(),
}));

jest.mock('../../../generated/ts/workflow_service', () => ({
  WorkflowServiceClient: jest.fn(),
  Granularity: {
    GRANULARITY_UNSPECIFIED: 0,
    DAILY: 1,
    WEEKLY: 2,
    MONTHLY: 3,
  },
}));

jest.mock('../tracing-utils', () => ({
  injectTraceContextToGrpcMetadata: jest.fn(),
}));

import type { AnalyticsResponse } from '../../../generated/ts/workflow_service';

describe('AnalyticsController', () => {
  let controller: AnalyticsController;
  let mockAnalyticsService: { getAnalytics: jest.Mock };

  const mockResponse: AnalyticsResponse = {
    totalSessions: 100,
    completedSessions: 85,
    averageDuration: 1800,
    averageScore: 7.5,
  };

  beforeEach(async () => {
    mockAnalyticsService = {
      getAnalytics: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AnalyticsController],
      providers: [
        { provide: AnalyticsService, useValue: mockAnalyticsService },
      ],
    }).compile();

    controller = module.get<AnalyticsController>(AnalyticsController);
  });

  describe('GET /analytics', () => {
    it('should return analytics data for valid query params', async () => {
      mockAnalyticsService.getAnalytics.mockResolvedValue(mockResponse);

      const query = {
        periodStart: '2024-01-01T00:00:00Z',
        periodEnd: '2024-01-31T23:59:59Z',
        granularity: GranularityParam.Monthly,
      };

      const result = await controller.getAnalytics(query);

      expect(result).toEqual(mockResponse);
      expect(mockAnalyticsService.getAnalytics).toHaveBeenCalledWith(
        '2024-01-01T00:00:00Z',
        '2024-01-31T23:59:59Z',
        GranularityParam.Monthly,
      );
    });

    it('should call service with daily granularity', async () => {
      mockAnalyticsService.getAnalytics.mockResolvedValue(mockResponse);

      const query = {
        periodStart: '2024-03-01T00:00:00Z',
        periodEnd: '2024-03-07T23:59:59Z',
        granularity: GranularityParam.Daily,
      };

      await controller.getAnalytics(query);

      expect(mockAnalyticsService.getAnalytics).toHaveBeenCalledWith(
        '2024-03-01T00:00:00Z',
        '2024-03-07T23:59:59Z',
        GranularityParam.Daily,
      );
    });

    it('should call service with weekly granularity', async () => {
      mockAnalyticsService.getAnalytics.mockResolvedValue(mockResponse);

      const query = {
        periodStart: '2024-02-01T00:00:00Z',
        periodEnd: '2024-02-28T23:59:59Z',
        granularity: GranularityParam.Weekly,
      };

      await controller.getAnalytics(query);

      expect(mockAnalyticsService.getAnalytics).toHaveBeenCalledWith(
        '2024-02-01T00:00:00Z',
        '2024-02-28T23:59:59Z',
        GranularityParam.Weekly,
      );
    });

    it('should propagate errors from the service', async () => {
      mockAnalyticsService.getAnalytics.mockRejectedValue(
        new Error('gRPC unavailable'),
      );

      const query = {
        periodStart: '2024-01-01T00:00:00Z',
        periodEnd: '2024-01-31T23:59:59Z',
        granularity: GranularityParam.Monthly,
      };

      await expect(controller.getAnalytics(query)).rejects.toThrow(
        'gRPC unavailable',
      );
    });
  });
});
