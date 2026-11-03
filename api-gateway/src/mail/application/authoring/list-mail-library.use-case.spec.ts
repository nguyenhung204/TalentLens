import { ListMailLibraryUseCase } from './list-mail-library.use-case';

describe('ListMailLibraryUseCase', () => {
  it('aggregates the four repository reads; adminDesigns passes through', async () => {
    const repo = {
      listReleasedDesigns: jest.fn().mockResolvedValue(['sd']),
      listSystemTemplates: jest.fn().mockResolvedValue(['st']),
      listOrganizationDesigns: jest.fn().mockResolvedValue(['od']),
      listCustomTemplates: jest.fn().mockResolvedValue(['ct']),
      listAdminDesigns: jest.fn().mockResolvedValue(['ad']),
    };
    const useCase = new ListMailLibraryUseCase(repo as never);
    await expect(useCase.execute('u')).resolves.toEqual({
      system_designs: ['sd'],
      system_templates: ['st'],
      organization_designs: ['od'],
      custom_templates: ['ct'],
    });
    expect(repo.listOrganizationDesigns).toHaveBeenCalledWith('u');
    expect(repo.listCustomTemplates).toHaveBeenCalledWith('u');
    await expect(useCase.adminDesigns()).resolves.toEqual(['ad']);
  });
});
