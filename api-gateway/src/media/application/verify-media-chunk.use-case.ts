import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Client as MinioClient } from 'minio';
import { MediaUploadRepository } from '../../database';
import { MINIO_CLIENT } from '../../files/minio.provider';
import { verifyUploadedObject } from '../../files/uploaded-object';
import { VerifyChunkDto } from '../../interviews/dto';
import { MEDIA_BUCKET } from '../domain/media-storage';
import { storedTypeMatchesReservation, uploadPolicyFor } from '../media-types';

/** Verify a chunk exists in MinIO and mark its reservation uploaded. */
@Injectable()
export class VerifyMediaChunkUseCase {
  constructor(
    private readonly uploads: MediaUploadRepository,
    @Inject(MINIO_CLIENT) private readonly minio: MinioClient,
  ) {}

  async execute(sessionId: string, dto: VerifyChunkDto) {
    const row = await this.uploads.findReservation(
      dto.reservation_id,
      sessionId,
    );
    if (!row) throw new NotFoundException('Reservation not found');

    const path = String(row.minio_path);
    if (!path.startsWith(`s3://${MEDIA_BUCKET}/`)) {
      throw new BadRequestException('Invalid minio path');
    }
    const objectName = path.slice(`s3://${MEDIA_BUCKET}/`.length);

    let size: number;
    try {
      let contentType: string;
      ({ size, contentType } = await verifyUploadedObject(
        this.minio,
        MEDIA_BUCKET,
        objectName,
        uploadPolicyFor(String(row.media_type)),
      ));
      const declared = (row.content_type as string | null | undefined) ?? null;
      if (!storedTypeMatchesReservation(declared, contentType)) {
        await this.minio
          .removeObject(MEDIA_BUCKET, objectName)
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
}
