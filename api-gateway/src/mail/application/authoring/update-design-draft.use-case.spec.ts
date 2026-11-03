import { NotFoundException } from '@nestjs/common';
import { UpdateDesignDraftUseCase } from './update-design-draft.use-case';

describe('UpdateDesignDraftUseCase', () => {
  const tx = { execute: jest.fn((fn: (c: unknown) => unknown) => fn({})) };

  it('404 message when the draft is unknown', async () => {
    const repo = { updateDraft: jest.fn().mockResolvedValue(null) };
    const useCase = new UpdateDesignDraftUseCase(tx as never, repo as never);
    await expect(useCase.execute('v', {})).rejects.toThrow(
      new NotFoundException('Draft mail design not found'),
    );
  });

  it('validates style (50) and leaves untouched fields undefined', async () => {
    const repo = { updateDraft: jest.fn().mockResolvedValue({ id: 'v' }) };
    const useCase = new UpdateDesignDraftUseCase(tx as never, repo as never);
    await useCase.execute('v', { style: ' modern ' });
    expect(repo.updateDraft).toHaveBeenCalledWith({}, 'v', {
      name: undefined,
      html: undefined,
      style: 'modern',
    });
    await expect(
      useCase.execute('v', { style: 'x'.repeat(51) }),
    ).rejects.toThrow('Style is required and must be at most 50 characters');
  });
});
