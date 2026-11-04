import { BadRequestException, NotFoundException } from '@nestjs/common';
import { VerifyMediaChunkUseCase } from './verify-media-chunk.use-case';

const SESSION_ID = 'session-1';
const RESERVATION_ID = 'reservation-1';

function setup(reservation: Record<string, unknown> | null) {
  const uploads = {
    findReservation: jest.fn().mockResolvedValue(reservation),
    markReservationFailed: jest.fn().mockResolvedValue(undefined),
    markReservationVerified: jest.fn().mockResolvedValue(undefined),
  };
  const minio = {
    statObject: jest.fn(),
    removeObject: jest.fn().mockResolvedValue(undefined),
  };
  const useCase = new VerifyMediaChunkUseCase(uploads as any, minio as any);
  const run = () =>
    useCase.execute(SESSION_ID, {
      reservation_id: RESERVATION_ID,
      byte_size: 1,
    } as any);
  return { uploads, minio, run };
}

describe('VerifyMediaChunkUseCase', () => {
  it('rejects an unknown reservation with NotFoundException "Reservation not found"', async () => {
    const { run, uploads } = setup(null);

    await expect(run()).rejects.toThrow(NotFoundException);
    await expect(run()).rejects.toThrow('Reservation not found');
    expect(uploads.markReservationVerified).not.toHaveBeenCalled();
  });

  it('rejects a reservation outside the media bucket with "Invalid minio path" and does not touch MinIO', async () => {
    const { run, minio, uploads } = setup({
      id: RESERVATION_ID,
      media_type: 'video',
      minio_path: 's3://other-bucket/x.webm',
    });

    await expect(run()).rejects.toThrow(BadRequestException);
    await expect(run()).rejects.toThrow('Invalid minio path');
    expect(minio.statObject).not.toHaveBeenCalled();
    expect(uploads.markReservationFailed).not.toHaveBeenCalled();
  });

  it('keeps the reservation retryable when storage fails with a non-policy error', async () => {
    const { run, minio, uploads } = setup({
      id: RESERVATION_ID,
      media_type: 'video',
      minio_path: 's3://interview-platform/a.webm',
    });
    minio.statObject.mockRejectedValue(new Error('storage down'));

    await expect(run()).rejects.toThrow('storage down');
    expect(uploads.markReservationFailed).not.toHaveBeenCalled();
  });
});
