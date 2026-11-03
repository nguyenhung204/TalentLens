import type { BullMQProducerService } from '../../bullmq';
import type { GrpcClientService } from '../../grpc-client';

/** Queue port used after commit to wake the delivery worker (implemented by BullMQProducerService). */
export type MailQueueProducer = Pick<BullMQProducerService, 'enqueue'>;

/** AI drafting port (implemented by GrpcClientService). */
export type InvitationDraftGenerator = Pick<
  GrpcClientService,
  'callGenerateInvitationEmailDrafts'
>;
