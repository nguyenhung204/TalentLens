import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RolesGuard } from '../auth/roles/roles.guard';
import { FileModule } from '../files/file.module';
import { JobDescriptionModule } from '../job-descriptions/jd.module';
import { OutboxModule } from '../outbox/outbox.module';
import { pgPoolProvider } from '../interviews/pg.provider';
import { CampaignsController } from './campaigns.controller';
import { CampaignsService } from './campaigns.service';
import { CvImportService } from './cv-import.service';

@Module({
  imports: [ConfigModule, FileModule, OutboxModule, JobDescriptionModule],
  controllers: [CampaignsController],
  providers: [pgPoolProvider, CampaignsService, CvImportService, RolesGuard],
  exports: [CampaignsService, CvImportService],
})
export class CampaignsModule {}
