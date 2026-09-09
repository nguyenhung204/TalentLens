import { Controller, Get, HttpCode, HttpStatus, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../auth/decorators/public.decorator';
import { DependencyCheckerService } from './dependency-checker.service';

@Controller('health')
export class HealthController {
  constructor(private readonly dependencies: DependencyCheckerService) {}

  @Public()
  @Get()
  check() {
    return {
      status: 'ok',
      service: 'api-gateway',
      timestamp: new Date().toISOString(),
    };
  }

  @Public()
  @Get('ready')
  @HttpCode(HttpStatus.OK)
  async ready(@Res({ passthrough: true }) response: Response) {
    const dependencies = await this.dependencies.check();
    const ready = Object.values(dependencies).every(
      (item) => item.status === 'up',
    );
    response.status(ready ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return {
      status: ready ? 'ready' : 'not_ready',
      dependencies,
    };
  }
}
