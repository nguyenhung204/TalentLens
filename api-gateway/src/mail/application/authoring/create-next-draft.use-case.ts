import { Injectable, NotFoundException } from '@nestjs/common';
import { TransactionManager } from '../../../database';
import { MailAuthoringRepository } from '../../../database/repositories/mail-authoring.repository';

/** Opens the next draft version of an existing system design. */
@Injectable()
export class CreateNextDraftUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly repository: MailAuthoringRepository,
  ) {}

  async execute(userId: string, designId: string) {
    const version = await this.tx.execute((client) =>
      this.repository.createDraftVersion(client, designId, userId),
    );
    if (!version) throw new NotFoundException('Mail design not found');
    return version;
  }
}
