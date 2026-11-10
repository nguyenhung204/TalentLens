import { MODULE_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { CampaignRepository, TransactionManager } from '../database';
import { BulkAudienceRepository } from '../database/repositories/bulk-audience.repository';
import { MailRepository } from '../database/repositories/mail.repository';
import { MailAuthoringRepository } from '../database/repositories/mail-authoring.repository';
import { GrpcClientService } from '../grpc-client';
import { BullMQProducerService } from '../bullmq';
import { AdminAuditService } from '../admin-ops/admin-audit.service';
import { MailModule } from './mail.module';
import { MailService } from './mail.service';
import { MailAuthoringService } from './mail-authoring.service';
import { ResendMailUseCase } from './application/resend-mail.use-case';
import { ListMailDeliveriesUseCase } from './application/list-mail-deliveries.use-case';
import { InvitationComposer } from './application/invitation-composer';
import { DesignResolver } from './application/authoring/design-resolver';

const providers = (
  Reflect.getMetadata(MODULE_METADATA.PROVIDERS, MailModule) as Array<{
    name: string;
  }>
).map((p) => p.name);

/** Wires every use-case the facades depend on (DI graph, not behaviour). */
describe('MailModule use-case wiring', () => {
  it('registers the mail and authoring use-cases next to the facades', () => {
    expect(providers).toEqual(
      expect.arrayContaining([
        'MailService',
        'MailAuthoringService',
        'InvitationComposer',
        'GetInvitationEmailDraftsUseCase',
        'SendInvitationEmailUseCase',
        'BulkSendInvitationEmailsUseCase',
        'PreviewMailUseCase',
        'ListMailDeliveriesUseCase',
        'ResendMailUseCase',
        'DesignResolver',
        'ListMailLibraryUseCase',
        'CreateDesignDraftUseCase',
        'CreateNextDraftUseCase',
        'UpdateDesignDraftUseCase',
        'ReleaseDesignUseCase',
        'CreateOrganizationDesignUseCase',
        'CreateCustomTemplateUseCase',
        'UpdateCustomTemplateUseCase',
        'AttachCampaignMailUseCase',
        'ResolveBulkAudienceUseCase',
        'BulkSendByFilterUseCase',
      ]),
    );
    expect(new Set(providers).size).toBe(providers.length);
  });

  it('resolves both facades from the use-case providers with one instance per use-case', async () => {
    const useCases = (
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, MailModule) as Array<{
        name: string;
      }>
    ).filter(
      (p) =>
        p.name.endsWith('UseCase') ||
        p === (InvitationComposer as unknown) ||
        p === (DesignResolver as unknown),
    );
    const moduleRef = await Test.createTestingModule({
      providers: [
        MailService,
        MailAuthoringService,
        ...(useCases as never[]),
        { provide: TransactionManager, useValue: {} },
        { provide: MailRepository, useValue: {} },
        { provide: MailAuthoringRepository, useValue: {} },
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: GrpcClientService, useValue: {} },
        { provide: BullMQProducerService, useValue: {} },
        { provide: AdminAuditService, useValue: {} },
        { provide: CampaignRepository, useValue: {} },
        { provide: BulkAudienceRepository, useValue: {} },
      ],
    }).compile();

    expect(moduleRef.get(MailService)).toBeInstanceOf(MailService);
    expect(moduleRef.get(MailAuthoringService)).toBeInstanceOf(
      MailAuthoringService,
    );
    const resend = moduleRef.get(ResendMailUseCase);
    expect(resend['deliveries']).toBe(moduleRef.get(ListMailDeliveriesUseCase));
  });
});
