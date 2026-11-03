import { NotFoundException } from '@nestjs/common';
import { CreateNextDraftUseCase } from './create-next-draft.use-case';

describe('CreateNextDraftUseCase', () => {
  it('returns the new draft version, 404 message when the design is unknown', async () => {
    const tx = { execute: jest.fn((fn: (c: unknown) => unknown) => fn({})) };
    const repo = { createDraftVersion: jest.fn().mockResolvedValue(null) };
    const useCase = new CreateNextDraftUseCase(tx as never, repo as never);
    await expect(useCase.execute('u', 'd')).rejects.toThrow(
      new NotFoundException('Mail design not found'),
    );
    expect(repo.createDraftVersion).toHaveBeenCalledWith({}, 'd', 'u');
    repo.createDraftVersion.mockResolvedValue({ id: 'v2' });
    await expect(useCase.execute('u', 'd')).resolves.toEqual({ id: 'v2' });
  });
});
