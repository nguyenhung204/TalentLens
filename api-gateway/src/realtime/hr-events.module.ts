import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { HrEventAccessService } from './hr-event-access.service';
import { HrEventsGateway } from './hr-events.gateway';

/**
 * Provides the HR Events WebSocket gateway (`/events` namespace) as a single
 * injectable service for any module that needs to push real-time updates to
 * recruiter clients (CvService, CvAnalysisService, campaigns, invites).
 *
 * Imports AuthModule for JwtService (handshake auth). Room authorization goes through
 * HrEventAccessService (repository provided by the global DatabaseModule).
 *
 * Consumers inject `HrEventsGateway` directly and call `emit*` methods —
 * no EventEmitter2 indirection is used, because the app does not register
 * `EventEmitterModule` and this path has lower latency and clearer tracing.
 */
@Module({
  imports: [AuthModule],
  providers: [HrEventAccessService, HrEventsGateway],
  exports: [HrEventsGateway],
})
export class HrEventsModule {}
