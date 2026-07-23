import { forwardRef, Module } from '@nestjs/common';
import { RealtimeGateway } from './realtime.gateway';
import { AuthModule } from '../auth/auth.module';
import { GrpcClientModule } from '../grpc-client/grpc-client.module';
import { AudioStreamManager } from './audio-stream-manager';
import { InterviewModule } from '../interviews/interview.module';

@Module({
  imports: [AuthModule, GrpcClientModule, forwardRef(() => InterviewModule)],
  providers: [RealtimeGateway, AudioStreamManager],
  exports: [RealtimeGateway, AudioStreamManager],
})
export class RealtimeGatewayModule {}
