import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CvController } from './cv.controller';
import { CvService } from './cv.service';
import { CvConsumer } from './cv.consumer';
import { pgPoolProvider } from './pg.provider';
import { FileModule } from '../files/file.module';
import { OutboxModule } from '../outbox/outbox.module';

@Module({
  imports: [ConfigModule, FileModule, OutboxModule],
  controllers: [CvController],
  providers: [pgPoolProvider, CvService, CvConsumer],
  exports: [CvService],
})
export class CvModule {}
