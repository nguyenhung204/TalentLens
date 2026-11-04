import { Injectable } from '@nestjs/common';
import { CvRepository } from '../../database';
import { verifyCvOwnership } from './owned-cv';

/**
 * Get stored JD match result for a CV document.
 * Includes `language` from the row so clients can skip rematch when locale matches.
 */
@Injectable()
export class GetJdMatchResultUseCase {
  constructor(private readonly cvRepo: CvRepository) {}

  async execute(
    userId: string,
    fileId: string,
  ): Promise<Record<string, unknown> | null> {
    await verifyCvOwnership(this.cvRepo, userId, fileId);

    return this.cvRepo.findJdMatchResult(fileId, userId);
  }
}
