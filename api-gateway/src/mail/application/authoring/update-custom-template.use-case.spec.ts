import { NotFoundException } from '@nestjs/common';
import { UpdateCustomTemplateUseCase } from './update-custom-template.use-case';

describe('UpdateCustomTemplateUseCase', () => {
  const tx = { execute: jest.fn((fn: (c: unknown) => unknown) => fn({})) };

  it('404 message when the template is unknown', async () => {
    const repo = { updateCustomTemplate: jest.fn().mockResolvedValue(null) };
    const useCase = new UpdateCustomTemplateUseCase(tx as never, repo as never);
    await expect(useCase.execute('u', 't', {})).rejects.toThrow(
      new NotFoundException('Custom mail template not found'),
    );
  });

  it('validates content and name, sanitizes html, leaves untouched fields undefined', async () => {
    const repo = {
      updateCustomTemplate: jest.fn().mockResolvedValue({ id: 't' }),
    };
    const useCase = new UpdateCustomTemplateUseCase(tx as never, repo as never);
    await useCase.execute('u', 't', {
      name: ' New ',
      content: { subject: ' S ', body: ' B ', language: 'vi' },
    });
    expect(repo.updateCustomTemplate).toHaveBeenCalledWith({}, 'u', 't', {
      name: 'New',
      html: undefined,
      content: { subject: 'S', body: 'B', language: 'vi' },
    });
    await expect(
      useCase.execute('u', 't', { name: 'x'.repeat(256) }),
    ).rejects.toThrow(
      'Template name is required and must be at most 255 characters',
    );
  });
});
