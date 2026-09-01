import { Module } from '@nestjs/common';
import { SessionQueryService } from './session-query.service';
import { SttHotwordsService } from './stt-hotwords.service';

/**
 * Read-side interview dependencies shared by HTTP and WebSocket adapters.
 * It is independent from RealtimeGatewayModule, preventing a module cycle.
 */
@Module({
  providers: [SessionQueryService, SttHotwordsService],
  exports: [SessionQueryService, SttHotwordsService],
})
export class InterviewReadModule {}
