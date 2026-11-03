import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { GetCvAnalysisUseCase } from './get-cv-analysis.use-case';

describe('GetCvAnalysisUseCase', () => {
  const userId = 'user-1';
  const fileId = 'file-1';

  function build(overrides: { getOwner?: unknown; findAnalysis?: jest.Mock }) {
    const cvRepo = {
      getOwner: jest
        .fn()
        .mockResolvedValue(
          'getOwner' in overrides ? overrides.getOwner : userId,
        ),
      findAnalysis: overrides.findAnalysis ?? jest.fn().mockResolvedValue(null),
    };
    return { cvRepo, useCase: new GetCvAnalysisUseCase(cvRepo as any) };
  }

  it('404s with the exact message when the CV does not exist', async () => {
    const { cvRepo, useCase } = build({ getOwner: null });

    await expect(useCase.execute(userId, fileId)).rejects.toThrow(
      new NotFoundException('CV document not found.'),
    );
    expect(cvRepo.findAnalysis).not.toHaveBeenCalled();
  });

  it('403s with the exact message when another user owns the CV', async () => {
    const { useCase } = build({ getOwner: 'someone-else' });

    await expect(useCase.execute(userId, fileId)).rejects.toThrow(
      new ForbiddenException(
        'You do not have permission to access this CV document.',
      ),
    );
  });

  it('returns the requested language without fallback', async () => {
    const findAnalysis = jest
      .fn()
      .mockResolvedValueOnce({ analysis_data: { skills: ['ts'] } });
    const { useCase } = build({ findAnalysis });

    await expect(useCase.execute(userId, fileId)).resolves.toEqual({
      data: { skills: ['ts'] },
      actualLanguage: 'en',
      isFallback: false,
    });
    expect(findAnalysis).toHaveBeenCalledTimes(1);
    expect(findAnalysis).toHaveBeenCalledWith(fileId, userId, 'en');
  });

  it('falls back to the other language and flags it', async () => {
    const findAnalysis = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ analysis_data: { skills: ['vi'] } });
    const { useCase } = build({ findAnalysis });

    await expect(useCase.execute(userId, fileId, 'vi')).resolves.toEqual({
      data: { skills: ['vi'] },
      actualLanguage: 'en',
      isFallback: true,
    });
    expect(findAnalysis.mock.calls).toEqual([
      [fileId, userId, 'vi'],
      [fileId, userId, 'en'],
    ]);
  });

  it('404s with the exact message when no language is stored', async () => {
    const { useCase } = build({});

    await expect(useCase.execute(userId, fileId)).rejects.toThrow(
      new NotFoundException(
        'Analysis has not been performed for this CV document.',
      ),
    );
  });
});
