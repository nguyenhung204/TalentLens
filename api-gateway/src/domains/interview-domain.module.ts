import { Module } from '@nestjs/common';
import { InterviewModule } from '../interviews/interview.module';
import { HistoryModule } from '../history/history.module';
import { RealtimeGatewayModule } from '../realtime/realtime.module';
import { MediaModule } from '../media/media.module';
import { ConsentsModule } from '../consents/consents.module';
import { GrpcClientModule } from '../grpc-client/grpc-client.module';
import { BullMQModule } from '../bullmq/bullmq.module';

/**
 * InterviewDomainModule — live interview experience.
 *
 * Groups: session management, real-time audio/WebSocket gateway,
 * media recording, consent capture, gRPC client to AI/Workflow services,
 * and background job processing (BullMQ).
 */
@Module({
  imports: [
    GrpcClientModule,
    BullMQModule,
    InterviewModule,
    HistoryModule,
    RealtimeGatewayModule,
    MediaModule,
    ConsentsModule,
  ],
})
export class InterviewDomainModule {}
