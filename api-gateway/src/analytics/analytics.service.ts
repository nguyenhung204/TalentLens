import { Injectable, Logger } from '@nestjs/common';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
import {
  Granularity,
  type AnalyticsQuery,
  type AnalyticsResponse,
} from '../../../generated/ts/workflow_service';
import { GranularityParam } from './dto';

@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);

  constructor(private readonly grpcClient: GrpcClientService) {}

  async getAnalytics(
    periodStart: string,
    periodEnd: string,
    granularity: GranularityParam,
  ): Promise<AnalyticsResponse> {
    const request: AnalyticsQuery = {
      periodStart,
      periodEnd,
      granularity: this.mapGranularity(granularity),
    };

    this.logger.debug(
      `Fetching analytics: ${periodStart} to ${periodEnd}, granularity=${granularity}`,
    );

    return this.grpcClient.callGetAnalytics(request);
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
