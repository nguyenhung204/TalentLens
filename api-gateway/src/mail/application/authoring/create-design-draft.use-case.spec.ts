import { CreateDesignDraftUseCase } from './create-design-draft.use-case';

describe('CreateDesignDraftUseCase', () => {
  it('validates name (255) and sanitizes html', async () => {
    const tx = { execute: jest.fn((fn: (c: unknown) => unknown) => fn({})) };
    const repo = {
      createDesignDraft: jest.fn().mockResolvedValue({ id: 'd' }),
    };
    const useCase = new CreateDesignDraftUseCase(tx as never, repo as never);
    await useCase.execute('u', {
      name: '  Elegant  ',
      language: 'en',
      html: '<div>{{content_body}}</div>',
      style: 'classic',
    });
    expect(repo.createDesignDraft).toHaveBeenCalledWith(
      {},
      {
        name: 'Elegant',
        language: 'en',
        html: expect.stringContaining('{{content_body}}'),
        style: 'classic',
        userId: 'u',
      },
    );
    await expect(
      Promise.resolve().then(() =>
        useCase.execute('u', {
          name: 'x'.repeat(256),
          language: 'en',
          html: '<div>{{content_body}}</div>',
          style: 'classic',
        }),
      ),
    ).rejects.toThrow(
      'Design name is required and must be at most 255 characters',
    );
  });
});
