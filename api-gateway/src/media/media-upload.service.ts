import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { Client as MinioClient } from 'minio';
import { randomUUID } from 'crypto';
import { MediaUploadRepository } from '../database';
import { MINIO_PRESIGN_CLIENT } from '../files/minio.provider';
import { RequestMediaUploadDto, ReserveMediaChunkDto } from './dto';
import { VerifyChunkDto, FinalizeManifestDto } from '../interviews/dto';
import { MediaSessionAccess } from './media-session-access.service';
import {
  MAX_PROCTOR_SNAPSHOTS_PER_SESSION,
  assertDeclaredContentType,
  extensionForContentType,
  uploadPolicyFor,
} from './media-types';
import { MEDIA_BUCKET as BUCKET } from './domain/media-storage';
import { FinalizeManifestUseCase } from './application/finalize-manifest.use-case';
import { VerifyMediaChunkUseCase } from './application/verify-media-chunk.use-case';

export {
  MAX_MEDIA_CHUNK_BYTES,
  MEDIA_CHUNK_UPLOAD_POLICY,
} from './media-types';

const EXPIRY = 900;

/** Candidate-side recording pipeline: presign → PUT → verify → manifest. */
@Injectable()
export class MediaUploadService {
  constructor(
    private readonly uploads: MediaUploadRepository,
    private readonly access: MediaSessionAccess,
    @Inject(MINIO_PRESIGN_CLIENT)
    private readonly presignClient: MinioClient,
    private readonly verifyChunkUseCase: VerifyMediaChunkUseCase,
    private readonly finalizeManifestUseCase: FinalizeManifestUseCase,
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
    return this.verifyChunkUseCase.execute(sessionId, dto);
  }

  /** Finalize media manifest after interview ends. */
  async finalizeManifest(
    userId: string,
    sessionId: string,
    dto: FinalizeManifestDto,
  ) {
    await this.access.assertWriteAccess(userId, sessionId);
    return this.finalizeManifestUseCase.execute(sessionId, dto);
  }
}
