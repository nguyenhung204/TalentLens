import {
  BadRequestException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CampaignRepository,
  CandidateRepository,
  CvImportRepository,
  CvRepository,
  TransactionManager,
} from '../../../database';
import { assertCampaignNotExpired } from '../../campaign-expiration';
import { ConfirmImportDraftDto } from '../../dto';
import {
  isConfirmableImportStatus,
  normalizeDraftContact,
} from '../../domain/cv-import-rules';
import { requireScopedCampaign } from '../scoped-campaign';

/**
 * Turn a reviewed import item into a campaign candidate: duplicate check,
 * candidate upsert, guarded link to the (still active) campaign, CV owner
 * assignment and item confirmation — all in one transaction.
 */
@Injectable()
export class ConfirmImportDraftUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly campaigns: CampaignRepository,
    private readonly cvs: CvRepository,
    private readonly candidates: CandidateRepository,
    private readonly imports: CvImportRepository,
  ) {}

  async execute(
    userId: string,
    campaignId: string,
    itemId: string,
    dto: ConfirmImportDraftDto,
  ) {
    const campaign = await requireScopedCampaign(
      this.campaigns,
      userId,
      campaignId,
    );
    assertCampaignNotExpired(campaign.expires_at);
    const item = await this.imports.findItem(itemId, campaignId);
    if (!item) throw new NotFoundException('Import item not found');
    if (!isConfirmableImportStatus(item.status)) {
      throw new BadRequestException('Import item cannot be confirmed yet');
    }

    const { email, fullName, phone } = normalizeDraftContact(dto);

    return this.tx.execute(async (client) => {
      const duplicate = await this.candidates.existsInCampaign(
        campaignId,
        email,
        item.candidate_id,
        client,
      );
      if (duplicate) {
        // Written inside the transaction, so it is rolled back when the
        // exception below propagates (same net effect as before).
        await this.imports.markItemDuplicate(client, itemId);
        throw new BadRequestException(
          'A candidate with this email is already in the campaign',
        );
      }

      const candidate = await this.candidates.upsert(
        {
          organizationId: campaign.organization_id,
          email,
          fullName,
          phone,
        },
        client,
      );

      const attached = await this.candidates.linkToCampaignIfActive(client, {
        campaignId,
        candidateId: candidate.id,
        cvDocumentId: item.cv_document_id,
      });
      if (!attached) {
        throw new GoneException('Campaign has expired');
      }

      if (item.cv_document_id) {
        await this.cvs.assignOwner(
          item.cv_document_id,
          campaign.organization_id,
          candidate.id,
          client,
        );
      }

      return this.imports.markItemConfirmed(client, {
        itemId,
        candidateId: candidate.id,
        email,
        fullName,
        phone,
      });
    });
  }
}
