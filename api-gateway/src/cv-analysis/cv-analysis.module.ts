import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CvAnalysisController } from './cv-analysis.controller';
import { CvAnalysisService } from './cv-analysis.service';
import { pgPoolProvider } from './pg.provider';
import { OutboxModule } from '../outbox/outbox.module';

@Module({
  imports: [ConfigModule, OutboxModule],
  controllers: [CvAnalysisController],
  providers: [pgPoolProvider, CvAnalysisService],
  exports: [CvAnalysisService],
})
export class CvAnalysisModule {}
