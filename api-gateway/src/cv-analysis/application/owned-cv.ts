import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { CvOwnerLookup } from './ports';

/**
 * Verify that the CV document exists and belongs to the requesting user.
 * Throws NotFoundException if CV doesn't exist, ForbiddenException if not owner.
 * Shared by every cv-analysis use-case; messages are part of the API contract.
 */
export async function verifyCvOwnership(
  cvRepo: CvOwnerLookup,
  userId: string,
  fileId: string,
): Promise<void> {
  const owner = await cvRepo.getOwner(fileId);

  if (owner === null) {
    throw new NotFoundException('CV document not found.');
  }

  if (owner !== userId) {
    throw new ForbiddenException(
      'You do not have permission to access this CV document.',
    );
  }
}
