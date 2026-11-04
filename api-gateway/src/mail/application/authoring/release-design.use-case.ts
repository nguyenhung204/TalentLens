import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { TransactionManager } from '../../../database';
import { AdminAuditService } from '../../../admin-ops/admin-audit.service';
import { MailAuthoringRepository } from '../../../database/repositories/mail-authoring.repository';

/** Publishes a draft system design; the audit entry is written in the same transaction. */
@Injectable()
export class ReleaseDesignUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly repository: MailAuthoringRepository,
    @Optional() private readonly audit?: AdminAuditService,
  ) {}

  async execute(versionId: string, actorUserId?: string) {
    const version = await this.tx.execute(async (client) => {
      const released = await this.repository.releaseVersion(client, versionId);
      if (released && actorUserId && this.audit) {
        await this.audit.record(
          {
            actorUserId,
            action: 'mail_design.release',
            entityType: 'mail_design_version',
            entityId: released.id,
            payload: {
              designId: released.design_id,
              designName: released.design_name,
              versionNumber: released.version_number,
              style: released.style,
              language: released.language,
            },
          },
          client,
        );
      }
      return released;
    });
    if (!version)
      throw new BadRequestException('Only a draft mail design can be released');
    return version;
  }
}
