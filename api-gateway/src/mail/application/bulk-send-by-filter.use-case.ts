import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { CampaignRepository } from '../../database';
import { BulkAudienceRepository } from '../../database/repositories/bulk-audience.repository';
import {
  decideBulkSend,
  decideBulkSendByHash,
  MAX_BULK_RECIPIENTS,
} from '../domain/bulk-audience-rules';
import type {
  BulkSendByFilterCommand,
  BulkSendByFilterResult,
} from '../mail.types';
import { BulkSendInvitationEmailsUseCase } from './bulk-send-invitation-emails.use-case';
import { loadAudienceFilter } from './resolve-bulk-audience.use-case';

/**
 * Sends the invitation mail to everyone matching the audience filter
 * (POST /mail/bulk-send/by-filter). Recipients are resolved again on the
 * server; `expected_count` (and `expected_hash`, when sent) is what HR
 * confirmed in the preview.
 */
@Injectable()
export class BulkSendByFilterUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly audience: BulkAudienceRepository,
    private readonly bulkSend: BulkSendInvitationEmailsUseCase,
  ) {}

  async execute(
    command: BulkSendByFilterCommand,
  ): Promise<BulkSendByFilterResult> {
    const filter = await loadAudienceFilter(
      this.campaigns,
      this.audience,
      command,
    );
    const inviteIds = await this.audience.resolveInviteIds(
      filter,
      MAX_BULK_RECIPIENTS + 1,
    );
    // With the previewed hash: exact set or 409. Without (older client):
    // count rule, sending the rest when fewer.
    const decision =
      command.expectedHash !== undefined
        ? decideBulkSendByHash(
            inviteIds,
            command.expectedCount,
            command.expectedHash,
          )
        : decideBulkSend(inviteIds.length, command.expectedCount);
    if (decision.kind === 'too_many') {
      throw new BadRequestException(
        `Audience exceeds ${MAX_BULK_RECIPIENTS} recipients`,
      );
    }
    if (decision.kind === 'changed') {
      throw new ConflictException('Audience changed');
    }
    if (inviteIds.length === 0) {
      return {
        total: 0,
        succeeded: 0,
        failed: 0,
        details: [],
        skipped_stale: decision.skippedStale,
      };
    }
    const result = await this.bulkSend.execute({
      actorUserId: command.actorUserId,
      inviteIds,
      subject: command.subject,
      body: command.body,
      designHtml: command.designHtml,
      language: command.language,
      organizationId: command.organizationId,
      requireSendable: filter.mailed,
    });
    return { ...result, skipped_stale: decision.skippedStale };
  }
}
