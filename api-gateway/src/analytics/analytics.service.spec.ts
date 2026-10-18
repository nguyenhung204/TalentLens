import { Test, TestingModule } from '@nestjs/testing';
import { AnalyticsService } from './analytics.service';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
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

import {
  Granularity,
  type AnalyticsResponse,
} from '../../../generated/ts/workflow_service';

describe('AnalyticsService', () => {
  let service: AnalyticsService;
  let mockGrpcClient: { callGetAnalytics: jest.Mock };

  const mockResponse: AnalyticsResponse = {
    totalSessions: 50,
    completedSessions: 40,
    averageDuration: 2400,
    averageScore: 8.2,
  };

  beforeEach(async () => {
    mockGrpcClient = {
      callGetAnalytics: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AnalyticsService,
        { provide: GrpcClientService, useValue: mockGrpcClient },
      ],
    }).compile();

    service = module.get<AnalyticsService>(AnalyticsService);
  });

  describe('getAnalytics', () => {
    it('returns null averages for a period without completed sessions', async () => {
      mockGrpcClient.callGetAnalytics.mockResolvedValue({
        totalSessions: 3,
        completedSessions: 0,
        averageDuration: 0,
        averageScore: 0,
      });

      const result = await service.getAnalytics(
        '2024-01-01T00:00:00Z',
        '2024-01-07T23:59:59Z',
        GranularityParam.Daily,
      );

      expect(result).toEqual({
        totalSessions: 3,
        completedSessions: 0,
        averageDuration: null,
        averageScore: null,
      });
    });

    it('should call gRPC client with DAILY granularity', async () => {
      mockGrpcClient.callGetAnalytics.mockResolvedValue(mockResponse);

      const result = await service.getAnalytics(
        '2024-01-01T00:00:00Z',
        '2024-01-07T23:59:59Z',
        GranularityParam.Daily,
      );

      expect(result).toEqual(mockResponse);
      expect(mockGrpcClient.callGetAnalytics).toHaveBeenCalledWith({
        periodStart: '2024-01-01T00:00:00Z',
        periodEnd: '2024-01-07T23:59:59Z',
        granularity: Granularity.DAILY,
      });
    });

    it('should call gRPC client with WEEKLY granularity', async () => {
      mockGrpcClient.callGetAnalytics.mockResolvedValue(mockResponse);

      await service.getAnalytics(
        '2024-02-01T00:00:00Z',
        '2024-02-28T23:59:59Z',
        GranularityParam.Weekly,
      );

      expect(mockGrpcClient.callGetAnalytics).toHaveBeenCalledWith({
        periodStart: '2024-02-01T00:00:00Z',
        periodEnd: '2024-02-28T23:59:59Z',
        granularity: Granularity.WEEKLY,
      });
    });

    it('should call gRPC client with MONTHLY granularity', async () => {
      mockGrpcClient.callGetAnalytics.mockResolvedValue(mockResponse);

      await service.getAnalytics(
        '2024-01-01T00:00:00Z',
        '2024-01-31T23:59:59Z',
        GranularityParam.Monthly,
      );

      expect(mockGrpcClient.callGetAnalytics).toHaveBeenCalledWith({
        periodStart: '2024-01-01T00:00:00Z',
        periodEnd: '2024-01-31T23:59:59Z',
        granularity: Granularity.MONTHLY,
      });
    });

    it('should propagate gRPC errors', async () => {
      mockGrpcClient.callGetAnalytics.mockRejectedValue(
        new Error('Workflow Service unavailable'),
      );

      await expect(
        service.getAnalytics(
          '2024-01-01T00:00:00Z',
          '2024-01-31T23:59:59Z',
          GranularityParam.Monthly,
        ),
      ).rejects.toThrow('Workflow Service unavailable');
    });
  });
});
