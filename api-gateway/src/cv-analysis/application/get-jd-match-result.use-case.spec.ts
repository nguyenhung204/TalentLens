import { NotFoundException } from '@nestjs/common';
import { GetJdMatchResultUseCase } from './get-jd-match-result.use-case';

describe('GetJdMatchResultUseCase', () => {
  const userId = 'user-1';
  const fileId = 'file-1';

  function build(owner: string | null = userId) {
    const cvRepo = {
      getOwner: jest.fn().mockResolvedValue(owner),
      findJdMatchResult: jest.fn(),
    };
    return { cvRepo, useCase: new GetJdMatchResultUseCase(cvRepo as any) };
  }

  it('returns null when no row exists', async () => {
    const { cvRepo, useCase } = build();
    cvRepo.findJdMatchResult.mockResolvedValue(null);

    await expect(useCase.execute(userId, fileId)).resolves.toBeNull();
  });

  it('merges language column onto match_result payload', async () => {
    const { cvRepo, useCase } = build();
    cvRepo.findJdMatchResult.mockResolvedValue({
      overall_score: { score: 72 },
      summary_verdict: 'Solid fit',
      language: 'vi',
    });

    const result = await useCase.execute(userId, fileId);

    expect(result).toEqual({
      overall_score: { score: 72 },
      summary_verdict: 'Solid fit',
      language: 'vi',
    });
    expect(cvRepo.getOwner).toHaveBeenCalledWith(fileId);
    expect(cvRepo.findJdMatchResult).toHaveBeenCalledWith(fileId, userId);
  });

  it('404s before reading when the CV does not exist', async () => {
    const { cvRepo, useCase } = build(null);

    await expect(useCase.execute(userId, fileId)).rejects.toThrow(
      new NotFoundException('CV document not found.'),
    );
    expect(cvRepo.findJdMatchResult).not.toHaveBeenCalled();
  });
});
