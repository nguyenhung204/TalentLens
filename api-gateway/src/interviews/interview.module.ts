import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { InterviewController } from './interview.controller';
import { InterviewService } from './interview.service';
import { SessionCompletedConsumer } from './session-completed.consumer';
import { AudioAssembledConsumer } from './audio-assembled.consumer';
import { WorkflowEventsConsumer } from './workflow-events.consumer';
import { OutboxModule } from '../outbox';
import { GrpcClientModule } from '../grpc-client';
import { RealtimeGatewayModule } from '../realtime';
import { pgPoolProvider } from './pg.provider';

@Module({
  imports: [
    ConfigModule,
    OutboxModule,
    GrpcClientModule,
    forwardRef(() => RealtimeGatewayModule),
  ],
  controllers: [InterviewController],
  providers: [
    pgPoolProvider,
    InterviewService,
    SessionCompletedConsumer,
    AudioAssembledConsumer,
    WorkflowEventsConsumer,
  ],
  exports: [InterviewService],
})
export class InterviewModule {}
