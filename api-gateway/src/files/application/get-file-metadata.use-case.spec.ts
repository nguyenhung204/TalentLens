import { NotFoundException } from '@nestjs/common';
import { GetFileMetadataUseCase } from './get-file-metadata.use-case';

describe('GetFileMetadataUseCase', () => {
  let useCase: GetFileMetadataUseCase;
  let mockCvRepo: { findByIdAndUser: jest.Mock };

  beforeEach(() => {
    mockCvRepo = { findByIdAndUser: jest.fn() };
    useCase = new GetFileMetadataUseCase(mockCvRepo as any);
  });

  it('should return metadata for existing file', async () => {
    const userId = 'user-123';
    const fileId = 'file-456';
    mockCvRepo.findByIdAndUser.mockResolvedValue({
      id: fileId,
      user_id: userId,
      file_size: 1024,
    });

    const result = await useCase.execute(userId, fileId);
    expect(result.id).toBe(fileId);
    expect(mockCvRepo.findByIdAndUser).toHaveBeenCalledWith(fileId, userId);
  });

  it('should throw NotFoundException for non-existent file', async () => {
    mockCvRepo.findByIdAndUser.mockResolvedValue(null);
    await expect(useCase.execute('user-123', 'nonexistent')).rejects.toThrow(
      NotFoundException,
    );
  });

  it("missing -> NotFoundException('File not found')", async () => {
    mockCvRepo.findByIdAndUser.mockResolvedValue(null);
    await expect(useCase.execute('user-123', 'file-456')).rejects.toMatchObject(
      { constructor: NotFoundException, message: 'File not found' },
    );
  });
});
