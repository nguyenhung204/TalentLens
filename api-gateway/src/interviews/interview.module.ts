import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { InterviewController } from './interview.controller';
import { InterviewService } from './interview.service';
import { SessionQueryService } from './session-query.service';
import { SttHotwordsService } from './stt-hotwords.service';
import { SessionCompletionService } from './session-completion.service';
import { InterviewProctoringService } from './interview-proctoring.service';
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
    SessionQueryService,
    SttHotwordsService,
    SessionCompletionService,
    InterviewService,
    InterviewProctoringService,
    SessionCompletedConsumer,
    AudioAssembledConsumer,
    WorkflowEventsConsumer,
  ],
  exports: [
    InterviewService,
    SessionQueryService,
    SttHotwordsService,
    SessionCompletionService,
    InterviewProctoringService,
  ],
})
export class InterviewModule {}
