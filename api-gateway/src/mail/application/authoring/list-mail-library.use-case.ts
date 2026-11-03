import { Injectable } from '@nestjs/common';
import { MailAuthoringRepository } from '../../../database/repositories/mail-authoring.repository';

/** Everything a recruiter can pick from when composing mail, plus the admin design list. */
@Injectable()
export class ListMailLibraryUseCase {
  constructor(private readonly repository: MailAuthoringRepository) {}

  execute(userId: string) {
    return Promise.all([
      this.repository.listReleasedDesigns(),
      this.repository.listSystemTemplates(),
      this.repository.listOrganizationDesigns(userId),
      this.repository.listCustomTemplates(userId),
    ]).then(
      ([
        system_designs,
        system_templates,
        organization_designs,
        custom_templates,
      ]) => ({
        system_designs,
        system_templates,
        organization_designs,
        custom_templates,
      }),
    );
  }

  adminDesigns() {
    return this.repository.listAdminDesigns();
  }
}
