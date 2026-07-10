import { Module } from '@nestjs/common';
import { RealtimeGateway } from './realtime.gateway';
import { AuthModule } from '../auth/auth.module';
import { GrpcClientModule } from '../grpc-client/grpc-client.module';
import { AudioStreamManager } from './audio-stream-manager';

@Module({
  imports: [AuthModule, GrpcClientModule],
  providers: [RealtimeGateway, AudioStreamManager],
  exports: [RealtimeGateway, AudioStreamManager],
})
export class RealtimeGatewayModule {}
