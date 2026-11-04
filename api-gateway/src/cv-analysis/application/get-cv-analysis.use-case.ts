import { Injectable, NotFoundException } from '@nestjs/common';
import { CvRepository } from '../../database';
import { CvAnalysisResult } from '../interfaces';
import { fallbackLanguage } from '../domain/language-fallback';
import { verifyCvOwnership } from './owned-cv';

export interface AnalysisResponse {
  data: CvAnalysisResult;
  actualLanguage: string;
  isFallback: boolean;
}

/**
 * Get stored analysis result for a CV document.
 * Verifies ownership and returns the result in the requested language.
 * Returns metadata about whether a fallback language was used.
 */
@Injectable()
export class GetCvAnalysisUseCase {
  constructor(private readonly cvRepo: CvRepository) {}

  async execute(
    userId: string,
    fileId: string,
    language: string = 'en',
  ): Promise<AnalysisResponse> {
    await verifyCvOwnership(this.cvRepo, userId, fileId);

    const analysisRow = await this.cvRepo.findAnalysis(
      fileId,
      userId,
      language,
    );

    if (analysisRow) {
      return {
        data: analysisRow.analysis_data as unknown as CvAnalysisResult,
        actualLanguage: language,
        isFallback: false,
      };
    }

    // If preferred language not available, try the other language (legacy data)
    const fallbackLang = fallbackLanguage(language);
    const fallbackRow = await this.cvRepo.findAnalysis(
      fileId,
      userId,
      fallbackLang,
    );

    if (fallbackRow) {
      return {
        data: fallbackRow.analysis_data as unknown as CvAnalysisResult,
        actualLanguage: fallbackLang,
        isFallback: true,
      };
    }

    throw new NotFoundException(
      'Analysis has not been performed for this CV document.',
    );
  }
}
