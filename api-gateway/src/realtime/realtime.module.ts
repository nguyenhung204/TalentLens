import { Module } from '@nestjs/common';
import { RealtimeGateway } from './realtime.gateway';
import { AuthModule } from '../auth/auth.module';
import { GrpcClientModule } from '../grpc-client/grpc-client.module';
import { AudioStreamManager } from './audio-stream-manager';
import { PendingQuestionStore } from './pending-question.store';
import { RealtimeEventEmitter } from './realtime-event-emitter.service';
import { RealtimeConnectionService } from './realtime-connection.service';
import { TtsPlaybackService } from './tts-playback.service';
import { InterviewRoomService } from './interview-room.service';
import { AudioIngressService } from './audio-ingress.service';
import { InterviewRealtimeLifecycleService } from './interview-realtime-lifecycle.service';
import { SessionActivityTracker } from './session-activity-tracker';
import { InterviewReadModule } from '../interviews/interview-read.module';
import {
  SESSION_REALTIME_NOTIFIER,
  WORKFLOW_REALTIME_NOTIFIER,
} from '../interviews/session-realtime.notifier';

@Module({
  imports: [AuthModule, GrpcClientModule, InterviewReadModule],
  providers: [
    RealtimeGateway,
    AudioStreamManager,
    PendingQuestionStore,
    RealtimeEventEmitter,
    RealtimeConnectionService,
    TtsPlaybackService,
    InterviewRoomService,
    AudioIngressService,
    InterviewRealtimeLifecycleService,
    SessionActivityTracker,
    {
      provide: SESSION_REALTIME_NOTIFIER,
      useExisting: RealtimeGateway,
    },
    {
      provide: WORKFLOW_REALTIME_NOTIFIER,
      useExisting: RealtimeGateway,
    },
  ],
  exports: [
    RealtimeGateway,
    AudioStreamManager,
    RealtimeEventEmitter,
    RealtimeConnectionService,
    TtsPlaybackService,
    InterviewRoomService,
    AudioIngressService,
    InterviewRealtimeLifecycleService,
    PendingQuestionStore,
    SESSION_REALTIME_NOTIFIER,
    WORKFLOW_REALTIME_NOTIFIER,
  ],
})
export class RealtimeGatewayModule {}
