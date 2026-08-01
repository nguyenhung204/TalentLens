import { forwardRef, Module } from '@nestjs/common';
import { RealtimeGateway } from './realtime.gateway';
import { AuthModule } from '../auth/auth.module';
import { GrpcClientModule } from '../grpc-client/grpc-client.module';
import { AudioStreamManager } from './audio-stream-manager';
import { InterviewModule } from '../interviews/interview.module';
import { SESSION_REALTIME_NOTIFIER } from '../interviews/session-realtime.notifier';

@Module({
  imports: [AuthModule, GrpcClientModule, forwardRef(() => InterviewModule)],
  providers: [
    RealtimeGateway,
    AudioStreamManager,
    {
      provide: SESSION_REALTIME_NOTIFIER,
      useExisting: RealtimeGateway,
    },
  ],
  exports: [RealtimeGateway, AudioStreamManager, SESSION_REALTIME_NOTIFIER],
})
export class RealtimeGatewayModule {}
