import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DatabaseModule } from '../database';
import { BullMQModule } from '../bullmq';
import { MailDeliveryWorker } from './mail-delivery.worker';

/**
 * Root module of the dedicated mail-worker process (MAIL_WORKER_PROCESS=true).
 *
 * It must NOT import AppModule: AppModule starts the gateway's Kafka consumers
 * (workflow events, session.completed, audio.assembled, …). A mail worker in
 * those consumer groups steals partitions from the API gateway and swallows
 * events it has no sockets to deliver — e.g. interview questions never reach
 * the candidate. Only what MailDeliveryWorker needs is wired here.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    BullMQModule,
  ],
  providers: [MailDeliveryWorker],
})
export class MailWorkerModule {}
