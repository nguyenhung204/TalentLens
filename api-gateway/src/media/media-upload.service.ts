import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Client as MinioClient } from 'minio';
import { randomUUID } from 'crypto';
import { DatabaseService, InterviewLifecycleRepository } from '../database';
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
    private readonly db: DatabaseService,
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
      const used = await this.db.query(
        `SELECT COUNT(*)::int AS n FROM media_upload_reservations
         WHERE session_id = $1 AND media_type = 'proctor_snapshot'
           AND status <> 'failed'`,
        [sessionId],
      );
      if ((used.rows[0]?.n ?? 0) >= MAX_PROCTOR_SNAPSHOTS_PER_SESSION) {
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

    await this.db.query(
      `INSERT INTO media_upload_reservations
       (id, session_id, media_type, question_index, chunk_index, minio_path, status, content_type)
       VALUES ($1,$2,$3,$4,$5,$6,'pending',$7)`,
      [
        reservationId,
        sessionId,
        dto.media_type,
        dto.question_index,
        dto.chunk_index,
        minioPath,
        declaredType,
      ],
    );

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

    const res = await this.db.query(
      `SELECT * FROM media_upload_reservations
       WHERE id = $1 AND session_id = $2`,
      [dto.reservation_id, sessionId],
    );
    if (!res.rows[0]) throw new NotFoundException('Reservation not found');

    const row = res.rows[0];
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
        await this.db.query(
          `UPDATE media_upload_reservations SET status = 'failed' WHERE id = $1`,
          [dto.reservation_id],
        );
      }
      throw error;
    }
    await this.db.query(
      `UPDATE media_upload_reservations
       SET status = 'verified', byte_size = $1, verified_at = NOW()
       WHERE id = $2`,
      [size, dto.reservation_id],
    );
    return { verified: true, byte_size: size };
  }

  /** Finalize media manifest after interview ends. */
  async finalizeManifest(
    userId: string,
    sessionId: string,
    dto: FinalizeManifestDto,
  ) {
    await this.access.assertWriteAccess(userId, sessionId);
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');

      // Serialize finalization for this session. This makes a browser retry a
      // new, explicit manifest revision rather than a racing duplicate write.
      const sessionRes = await client.query(
        `SELECT media_manifest_revision FROM interview_sessions
         WHERE id = $1 FOR UPDATE`,
        [sessionId],
      );
      if (!sessionRes.rows[0]) throw new NotFoundException('Session not found');
      const revision = (sessionRes.rows[0].media_manifest_revision ?? 0) + 1;

      const reservations = await client.query(
        `SELECT * FROM media_upload_reservations
         WHERE session_id = $1
           AND media_type <> 'proctor_snapshot'
         ORDER BY media_type, question_index, chunk_index, created_at`,
        [sessionId],
      );
      const verifiedRows = reservations.rows.filter(
        (row) => row.status === 'verified',
      );
      const pendingRows = reservations.rows.filter(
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

      await client.query(
        `INSERT INTO session_media_manifests (session_id, revision, manifest, is_complete, finalized_at)
         VALUES ($1, $2, $3, TRUE, NOW())`,
        [sessionId, revision, JSON.stringify(manifest)],
      );

      await client.query(
        `UPDATE interview_sessions
         SET media_manifest_revision = $1,
             status = CASE
               WHEN status IN (
                 'system_failed', 'forfeited', 'completed',
                 'evaluating', 'evaluation_failed', 'media_failed'
               ) THEN status
               ELSE 'awaiting_media'
             END
         WHERE id = $2`,
        [revision, sessionId],
      );

      // The interview itself is over once the complete recording is durable.
      // Report generation continues independently in the rich-media worker.
      await this.lifecycle.markCampaignCompleted(client, sessionId);

      // Ordering placeholders only: MediaRecorder timeslice is ~10s, but the
      // last chunk is usually shorter. rich-media-worker ffprobes each file
      // and rewrites start_ms/end_ms before chapter offsets / PiP seek map.
      for (const chunk of verifiedRows) {
        await client.query(
          `INSERT INTO interview_media
           (session_id, question_index, media_type, minio_path, start_ms, end_ms)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (session_id, minio_path) DO UPDATE SET
             question_index = EXCLUDED.question_index,
             media_type = EXCLUDED.media_type,
             start_ms = EXCLUDED.start_ms,
             end_ms = EXCLUDED.end_ms`,
          [
            sessionId,
            chunk.question_index,
            chunk.media_type,
            chunk.minio_path,
            chunk.chunk_index * 10_000,
            (chunk.chunk_index + 1) * 10_000,
          ],
        );
      }

      // The job ledger and outbox event share this transaction with the
      // manifest. Kafka can be unavailable or an event can be duplicated;
      // neither can make the recording disappear from post-processing.
      await client.query(
        `INSERT INTO rich_media_jobs
           (session_id, manifest_revision, status, attempt_count, next_attempt_at,
            lease_token, lease_expires_at, last_error, updated_at)
         VALUES ($1, $2, 'pending', 0, NOW(), NULL, NULL, NULL, NOW())
         ON CONFLICT (session_id) DO UPDATE SET
           manifest_revision = EXCLUDED.manifest_revision,
           status = 'pending',
           attempt_count = 0,
           next_attempt_at = NOW(),
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error = NULL,
           updated_at = NOW()`,
        [sessionId, revision],
      );

      await this.outbox.publishEvent(client, {
        aggregateType: 'session',
        aggregateId: sessionId,
        eventType: 'session.media_ready',
        topic: 'session.media_ready',
        payload: { sessionId, revision, timestamp: new Date().toISOString() },
      });

      await client.query('COMMIT');
      return {
        revision,
        chunk_count: verifiedRows.length,
        is_complete: true,
      };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}
