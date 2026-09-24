import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client as MinioClient } from 'minio';

export const MINIO_CLIENT = 'MINIO_CLIENT';
export const MINIO_PRESIGN_CLIENT = 'MINIO_PRESIGN_CLIENT';

export const minioClientProvider: Provider = {
  provide: MINIO_CLIENT,
  useFactory: (configService: ConfigService): MinioClient => {
    const endPoint = configService.get<string>('MINIO_ENDPOINT') ?? 'minio';
    const port = parseInt(
      configService.get<string>('MINIO_PORT') ?? '9000',
      10,
    );
    const accessKey =
      configService.get<string>('MINIO_ACCESS_KEY') ?? 'minioadmin';
    const secretKey =
      configService.get<string>('MINIO_SECRET_KEY') ?? 'minioadmin';

    return new MinioClient({
      endPoint,
      port,
      useSSL: false,
      accessKey,
      secretKey,
      region: 'us-east-1',
    });
  },
  inject: [ConfigService],
};

/**
 * Client that signs presigned URLs against the browser-facing host.
 * The host is part of the S3 V4 signature, so rewriting the hostname
 * after signing (old approach) breaks the signature. A static region is
 * required so minio-js signs offline instead of querying the (unreachable
 * from inside the container) public endpoint for the bucket region.
 */
export const minioPresignClientProvider: Provider = {
  provide: MINIO_PRESIGN_CLIENT,
  useFactory: (configService: ConfigService): MinioClient => {
    const endPoint =
      configService.get<string>('MINIO_PUBLIC_HOST') ?? 'localhost';
    const port = parseInt(
      configService.get<string>('MINIO_PUBLIC_PORT') ??
        configService.get<string>('MINIO_PORT') ??
        '9000',
      10,
    );
    const useSSL =
      configService.get<string>('MINIO_PUBLIC_USE_SSL') === 'true' ||
      port === 443;
    const accessKey =
      configService.get<string>('MINIO_ACCESS_KEY') ?? 'minioadmin';
    const secretKey =
      configService.get<string>('MINIO_SECRET_KEY') ?? 'minioadmin';

    return new MinioClient({
      endPoint,
      port,
      useSSL,
      accessKey,
      secretKey,
      region: 'us-east-1',
    });
  },
  inject: [ConfigService],
};
