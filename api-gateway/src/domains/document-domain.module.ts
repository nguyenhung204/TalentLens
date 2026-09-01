import { Module } from '@nestjs/common';
import { FileModule } from '../files/file.module';
import { CvModule } from '../cv/cv.module';
import { CvAnalysisModule } from '../cv-analysis/cv-analysis.module';
import { JobDescriptionModule } from '../job-descriptions/jd.module';

/**
 * DocumentDomainModule — document ingestion and analysis pipeline.
 *
 * Groups: file storage (MinIO), CV upload/processing, CV-JD matching
 * analysis, and job description management.
 */
@Module({
  imports: [FileModule, CvModule, CvAnalysisModule, JobDescriptionModule],
})
export class DocumentDomainModule {}
