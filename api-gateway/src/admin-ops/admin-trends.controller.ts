import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { TrendParamsDto, TrendQueryDto } from './admin-ops.dto';
import { GetTrendUseCase } from './application/get-trend.use-case';
import { DEFAULT_TREND_RANGE } from './domain/trend-window';

/** Admin monitoring trends: zero-filled hourly/daily buckets from the DB. */
@Controller('admin/ops/trends')
@UseGuards(RolesGuard)
@Roles(Role.Admin)
export class AdminTrendsController {
  constructor(private readonly getTrend: GetTrendUseCase) {}

  @Get(':metric')
  trend(@Param() params: TrendParamsDto, @Query() query: TrendQueryDto) {
    return this.getTrend.execute(
      params.metric,
      query.range ?? DEFAULT_TREND_RANGE,
    );
  }
}
