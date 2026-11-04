import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  InterviewLifecycleRepository,
  InterviewMediaRepository,
  MediaUploadRepository,
  TransactionManager,
} from '../../database';
import { FinalizeManifestDto } from '../../interviews/dto';
import { OutboxService } from '../../outbox/outbox.service';
import { manifestChunkIds, sameChunkSet } from '../domain/manifest-identity';

/** Finalize the media manifest after the interview ends (idempotent per verified chunk set). */
@Injectable()
export class FinalizeManifestUseCase {
  constructor(
    private readonly uploads: MediaUploadRepository,
    private readonly mediaRepo: InterviewMediaRepository,
    private readonly tx: TransactionManager,
    private readonly lifecycle: InterviewLifecycleRepository,
    private readonly outbox: OutboxService,
  ) {}

  async execute(sessionId: string, dto: FinalizeManifestDto) {
    return this.tx.execute(async (client) => {
      // Serialize finalization for this session: the row lock is the FIRST
      // statement of the transaction, so a concurrent or retried request
      // waits here and then reads the winner's committed manifest below.
      const sessionRow = await this.mediaRepo.lockMediaManifestRevision(
        client,
        sessionId,
      );
      if (!sessionRow) throw new NotFoundException('Session not found');
      const revision = (sessionRow.media_manifest_revision ?? 0) + 1;

      const reservations = await this.uploads.listManifestReservations(
        client,
        sessionId,
      );
      const verifiedRows = reservations.filter(
        (row) => row.status === 'verified',
      );
      const pendingRows = reservations.filter(
        (row) =>
          row.status === 'pending' &&
          (row.media_type === 'video' || row.media_type === 'screen'),
      );
      const hasCapture = verifiedRows.some(
        (row) => row.media_type === 'video' || row.media_type === 'screen',
      );
      if (!hasCapture) {
        throw new BadRequestException('No verified camera or screen media');
      }
      if (pendingRows.length > 0) {
        throw new BadRequestException(
          'Media uploads are still pending; retry finalization shortly',
        );
      }

      // Idempotent re-finalization: the same set of verified reservations is
      // the same recording, so answer with the existing revision and write
      // no new manifest, revision or outbox event. A manifest whose
      // identity cannot be read (legacy rows) counts as different.
      const previous = await this.uploads.findLatestCompleteManifest(
        client,
        sessionId,
      );
      if (
        previous &&
        sameChunkSet(
          manifestChunkIds(previous.manifest),
          verifiedRows.map((row) => row.id),
        )
      ) {
        // The only write: a `failed` job of this revision goes back to
        // `pending` (same transaction, same session row lock), so a candidate
        // retry does not wait for an admin. Other job states are untouched.
        await this.uploads.resetFailedRichMediaJob(
          client,
          sessionId,
          previous.revision,
        );
        return {
          revision: previous.revision,
          chunk_count: verifiedRows.length,
          is_complete: true,
        };
      }

      const manifest = {
        revision,
        chunks: verifiedRows.map((row) => ({
          reservation_id: row.id,
          media_type: row.media_type,
          question_index: row.question_index,
          chunk_index: row.chunk_index,
          minio_path: row.minio_path,
          byte_size: row.byte_size,
        })),
        summary: dto.summary,
        finalized_at: new Date().toISOString(),
      };

      await this.uploads.insertCompleteManifest(
        client,
        sessionId,
        revision,
        JSON.stringify(manifest),
      );

      await this.mediaRepo.applyMediaManifestRevision(
        client,
        sessionId,
        revision,
      );

      // The interview itself is over once the complete recording is durable.
      // Report generation continues independently in the rich-media worker.
      await this.lifecycle.markCampaignCompleted(client, sessionId);

      // Ordering placeholders only: MediaRecorder timeslice is ~10s, but the
      // last chunk is usually shorter. rich-media-worker ffprobes each file
      // and rewrites start_ms/end_ms before chapter offsets / PiP seek map.
      for (const chunk of verifiedRows) {
        await this.mediaRepo.upsertChunkPlaceholder(client, {
          sessionId,
          questionIndex: chunk.question_index,
          mediaType: chunk.media_type,
          minioPath: chunk.minio_path,
          startMs: chunk.chunk_index * 10_000,
          endMs: (chunk.chunk_index + 1) * 10_000,
        });
      }

      // The job ledger and outbox event share this transaction with the
      // manifest. Kafka can be unavailable or an event can be duplicated;
      // neither can make the recording disappear from post-processing.
      await this.uploads.requeueRichMediaJob(client, sessionId, revision);

      await this.outbox.publishEvent(client, {
        aggregateType: 'session',
        aggregateId: sessionId,
        eventType: 'session.media_ready',
        topic: 'session.media_ready',
        payload: { sessionId, revision, timestamp: new Date().toISOString() },
      });

      return {
        revision,
        chunk_count: verifiedRows.length,
        is_complete: true,
      };
    });
  }
}
