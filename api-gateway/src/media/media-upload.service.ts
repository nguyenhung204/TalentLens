import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Client as MinioClient } from 'minio';
import { randomUUID } from 'crypto';
import {
  InterviewLifecycleRepository,
  InterviewMediaRepository,
  MediaUploadRepository,
  TransactionManager,
} from '../database';
import { OutboxService } from '../outbox/outbox.service';
import { MINIO_CLIENT, MINIO_PRESIGN_CLIENT } from '../files/minio.provider';
import { RequestMediaUploadDto, ReserveMediaChunkDto } from './dto';
import { VerifyChunkDto, FinalizeManifestDto } from '../interviews/dto';
import { MediaSessionAccess } from './media-session-access.service';
import { verifyUploadedObject } from '../files/uploaded-object';
import {
  MAX_PROCTOR_SNAPSHOTS_PER_SESSION,
  assertDeclaredContentType,
  extensionForContentType,
  storedTypeMatchesReservation,
  uploadPolicyFor,
} from './media-types';
import { manifestChunkIds, sameChunkSet } from './domain/manifest-identity';

export {
  MAX_MEDIA_CHUNK_BYTES,
  MEDIA_CHUNK_UPLOAD_POLICY,
} from './media-types';

const BUCKET = 'interview-platform';
const EXPIRY = 900;

/** Candidate-side recording pipeline: presign → PUT → verify → manifest. */
@Injectable()
export class MediaUploadService {
  constructor(
    private readonly uploads: MediaUploadRepository,
    private readonly mediaRepo: InterviewMediaRepository,
    private readonly tx: TransactionManager,
    private readonly lifecycle: InterviewLifecycleRepository,
    private readonly outbox: OutboxService,
    private readonly access: MediaSessionAccess,
    @Inject(MINIO_CLIENT) private readonly minio: MinioClient,
    @Inject(MINIO_PRESIGN_CLIENT)
    private readonly presignClient: MinioClient,
  ) {}

  async requestUploadUrl(
    userId: string,
    sessionId: string,
    dto: RequestMediaUploadDto,
  ) {
    await this.access.assertWriteAccess(userId, sessionId);
    const fileId = randomUUID();
    const objectName = `sessions/${sessionId}/q${dto.question_index}/${dto.media_type}-${fileId}.webm`;
    const signed = await this.presignClient.presignedPutObject(
      BUCKET,
      objectName,
      EXPIRY,
    );
    return {
      upload_url: signed,
      minio_path: `s3://${BUCKET}/${objectName}`,
      expires_in_seconds: EXPIRY,
    };
  }

  /** Reserve a chunk upload slot — server assigns minio_path, client must verify after PUT. */
  async reserveChunk(
    userId: string,
    sessionId: string,
    dto: ReserveMediaChunkDto,
  ) {
    const declaredType = assertDeclaredContentType(
      dto.media_type,
      dto.content_type,
    );
    await this.access.assertWriteAccess(userId, sessionId);
    const isSnapshot = dto.media_type === 'proctor_snapshot';
    if (isSnapshot) {
      const used =
        await this.uploads.countActiveSnapshotReservations(sessionId);
      if (used >= MAX_PROCTOR_SNAPSHOTS_PER_SESSION) {
        throw new BadRequestException(
          `Proctoring snapshot limit (${MAX_PROCTOR_SNAPSHOTS_PER_SESSION}) reached`,
        );
      }
    }
    const reservationId = randomUUID();
    // The server names the object from the declared type: Safari records
    // fragmented MP4, Chrome/Firefox WebM, evidence frames are JPEG.
    const extension = extensionForContentType(declaredType);
    const objectName = isSnapshot
      ? `sessions/${sessionId}/proctor/q${dto.question_index}/snapshot-${dto.chunk_index}-${reservationId}${extension}`
      : `sessions/${sessionId}/${dto.media_type}/q${dto.question_index}/chunk-${dto.chunk_index}-${reservationId}${extension}`;
    const minioPath = `s3://${BUCKET}/${objectName}`;

    await this.uploads.insertPendingReservation({
      id: reservationId,
      sessionId,
      mediaType: dto.media_type,
      questionIndex: dto.question_index,
      chunkIndex: dto.chunk_index,
      minioPath,
      contentType: declaredType,
    });

    const signed = await this.presignClient.presignedPutObject(
      BUCKET,
      objectName,
      EXPIRY,
    );

    return {
      reservation_id: reservationId,
      upload_url: signed,
      minio_path: minioPath,
      // Bucket-relative key; proctoring events reference evidence by it.
      object_key: objectName,
      content_type: declaredType,
      max_bytes: uploadPolicyFor(dto.media_type).maxBytes,
      expires_in_seconds: EXPIRY,
    };
  }

  /** Verify chunk exists in MinIO and mark reservation uploaded. */
  async verifyChunk(userId: string, sessionId: string, dto: VerifyChunkDto) {
    await this.access.assertWriteAccess(userId, sessionId);

    const row = await this.uploads.findReservation(
      dto.reservation_id,
      sessionId,
    );
    if (!row) throw new NotFoundException('Reservation not found');

    const path = String(row.minio_path);
    if (!path.startsWith(`s3://${BUCKET}/`)) {
      throw new BadRequestException('Invalid minio path');
    }
    const objectName = path.slice(`s3://${BUCKET}/`.length);

    let size: number;
    try {
      let contentType: string;
      ({ size, contentType } = await verifyUploadedObject(
        this.minio,
        BUCKET,
        objectName,
        uploadPolicyFor(String(row.media_type)),
      ));
      const declared = (row.content_type as string | null | undefined) ?? null;
      if (!storedTypeMatchesReservation(declared, contentType)) {
        await this.minio
          .removeObject(BUCKET, objectName)
          .catch(() => undefined);
        throw new BadRequestException(
          `Uploaded content type "${contentType}" does not match the reserved "${declared}"`,
        );
      }
    } catch (error) {
      // Policy violations / missing object are final for this reservation
      // (the object, if any, was deleted). Storage outages propagate so the
      // client can retry verify without losing the reservation.
      if (error instanceof BadRequestException) {
        await this.uploads.markReservationFailed(dto.reservation_id);
      }
      throw error;
    }
    await this.uploads.markReservationVerified(dto.reservation_id, size);
    return { verified: true, byte_size: size };
  }

  /** Finalize media manifest after interview ends. */
  async finalizeManifest(
    userId: string,
    sessionId: string,
    dto: FinalizeManifestDto,
  ) {
    await this.access.assertWriteAccess(userId, sessionId);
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
      // nothing (no manifest, no job reset, no outbox event). A manifest whose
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
