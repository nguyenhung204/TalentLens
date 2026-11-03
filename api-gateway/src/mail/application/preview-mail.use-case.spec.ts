import { PreviewMailUseCase } from './preview-mail.use-case';
import { BulkSendInvitationEmailsUseCase } from './bulk-send-invitation-emails.use-case';
import { composerWith, mailRepo, txWith } from './testing/invite.fixture';

function build() {
  const tx = txWith();
  const { repo, delivered } = mailRepo();
  const composer = composerWith(tx, repo);
  const preview = new PreviewMailUseCase(composer);
  const bulk = new BulkSendInvitationEmailsUseCase(
    tx as never,
    { findCampaignMail: jest.fn().mockResolvedValue(null) } as never,
    composer,
    { enqueue: jest.fn().mockResolvedValue('job') } as never,
  );
  return { preview, bulk, delivered };
}

describe('PreviewMailUseCase', () => {
  it('preview with an invite id returns exactly the html that bulk send stores', async () => {
    const input = {
      subject: 'S {{campaign_title}}',
      body: 'Hi {{candidate_name}}\n\n{{interview_url}}',
      language: 'en' as const,
    };
    const { preview, bulk, delivered } = build();
    await bulk.execute({
      actorUserId: 'u',
      inviteIds: ['inv-1'],
      ...input,
    });
    const rendered = await preview.execute({
      actorUserId: 'u',
      inviteId: 'inv-1',
      ...input,
    });
    expect(rendered.html).toBe(delivered().htmlBody);
    expect(rendered.text).toBe(delivered().body);
  });

  it('rejects a client-supplied design that fails the design sanitizer', async () => {
    const { preview } = build();
    await expect(
      preview.execute({ actorUserId: 'u', designHtml: '<div>no slot</div>' }),
    ).rejects.toThrow('content_body');
  });

  it('without an invite id renders the sample invite in the requested language with defaults', async () => {
    const { preview } = build();
    const rendered = await preview.execute({
      actorUserId: 'u',
      language: 'en',
    });
    expect(rendered.html).toContain('Alex Morgan');
    expect(rendered.html).toContain('>Start interview</a>');
    expect(rendered.html).toContain('/i/preview');
  });
});
