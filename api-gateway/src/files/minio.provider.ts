import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client as MinioClient } from 'minio';

export const MINIO_CLIENT = 'MINIO_CLIENT';

export const minioClientProvider: Provider = {
  provide: MINIO_CLIENT,
  useFactory: (configService: ConfigService): MinioClient => {
    const endPoint =
      configService.get<string>('MINIO_ENDPOINT') ?? 'minio';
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
    });
  },
  inject: [ConfigService],
};
