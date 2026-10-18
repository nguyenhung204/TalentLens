import { Injectable, Logger } from '@nestjs/common';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
import {
  Granularity,
  type AnalyticsQuery,
  type AnalyticsResponse,
} from '../../../generated/ts/workflow_service';
import { GranularityParam } from './dto';

/**
 * HTTP view of the workflow analytics. Averages are null when the period has
 * no completed session: the proto doubles cannot carry "no data", and a 0
 * there would read as a real 0-second / 0-point average.
 */
export interface AnalyticsView {
  totalSessions: number;
  completedSessions: number;
  averageDuration: number | null;
  averageScore: number | null;
}

export function toAnalyticsView(response: AnalyticsResponse): AnalyticsView {
  const total = Number(response.totalSessions ?? 0);
  const completed = Number(response.completedSessions ?? 0);
  const hasData = completed > 0;
  return {
    totalSessions: total,
    completedSessions: completed,
    averageDuration: hasData ? (response.averageDuration ?? null) : null,
    averageScore: hasData ? (response.averageScore ?? null) : null,
  };
}

@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);

  constructor(private readonly grpcClient: GrpcClientService) {}

  async getAnalytics(
    periodStart: string,
    periodEnd: string,
    granularity: GranularityParam,
  ): Promise<AnalyticsView> {
    const request: AnalyticsQuery = {
      periodStart,
      periodEnd,
      granularity: this.mapGranularity(granularity),
    };

    this.logger.debug(
      `Fetching analytics: ${periodStart} to ${periodEnd}, granularity=${granularity}`,
    );

    return toAnalyticsView(await this.grpcClient.callGetAnalytics(request));
  }

  private mapGranularity(granularity: GranularityParam): Granularity {
    switch (granularity) {
      case GranularityParam.Daily:
        return Granularity.DAILY;
      case GranularityParam.Weekly:
        return Granularity.WEEKLY;
      case GranularityParam.Monthly:
        return Granularity.MONTHLY;
      default:
        return Granularity.GRANULARITY_UNSPECIFIED;
    }
  }
}
