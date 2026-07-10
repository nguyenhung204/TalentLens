import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { OutboxModule } from '../outbox/outbox.module';
import { JDController } from './jd.controller';
import { JDService } from './jd.service';
import { JDAnalyzedConsumer } from './jd-analyzed.consumer';
import { pgPoolProvider } from './pg.provider';

@Module({
  imports: [ConfigModule, OutboxModule],
  controllers: [JDController],
  providers: [pgPoolProvider, JDService, JDAnalyzedConsumer],
  exports: [JDService],
})
export class JobDescriptionModule {}
