import { Injectable, NotFoundException } from '@nestjs/common';
import { CvRepository } from '../../database';
import { FileMetadata } from '../interfaces';

/** cv_documents row scoped to its owner; 404 otherwise. */
@Injectable()
export class GetFileMetadataUseCase {
  constructor(private readonly cvRepo: CvRepository) {}

  async execute(userId: string, fileId: string): Promise<FileMetadata> {
    const row = await this.cvRepo.findByIdAndUser(fileId, userId);
    if (!row) {
      throw new NotFoundException('File not found');
    }
    return row as unknown as FileMetadata;
  }
}
