import { MailService } from './mail.service';

/** The facade only delegates; behaviour lives in application/*.use-case.spec.ts. */
describe('MailService facade delegation', () => {
  const drafts = { execute: jest.fn().mockResolvedValue('drafts') };
  const send = { execute: jest.fn().mockResolvedValue('sent') };
  const bulkSend = { execute: jest.fn().mockResolvedValue('bulk') };
  const preview = { execute: jest.fn().mockResolvedValue('preview') };
  const deliveries = {
    list: jest.fn().mockResolvedValue(['row']),
    get: jest.fn().mockResolvedValue('row'),
  };
  const resend = { execute: jest.fn().mockResolvedValue('resent') };
  const service = new MailService(
    drafts as never,
    send as never,
    bulkSend as never,
    preview as never,
    deliveries as never,
    resend as never,
  );

  it('delegates the invitation commands to their use-cases', async () => {
    const draftsCmd = { inviteId: 'i', actorUserId: 'u' };
    const sendCmd = {
      inviteId: 'i',
      actorUserId: 'u',
      subject: 's',
      body: 'b',
    };
    const bulkCmd = { actorUserId: 'u', inviteIds: ['i'] };
    const previewCmd = { actorUserId: 'u' };
    await expect(service.getInvitationEmailDrafts(draftsCmd)).resolves.toBe(
      'drafts',
    );
    await expect(service.sendInvitationEmail(sendCmd)).resolves.toBe('sent');
    await expect(service.bulkSendInvitationEmails(bulkCmd)).resolves.toBe(
      'bulk',
    );
    await expect(service.preview(previewCmd)).resolves.toBe('preview');
    expect(drafts.execute).toHaveBeenCalledWith(draftsCmd);
    expect(send.execute).toHaveBeenCalledWith(sendCmd);
    expect(bulkSend.execute).toHaveBeenCalledWith(bulkCmd);
    expect(preview.execute).toHaveBeenCalledWith(previewCmd);
  });

  it('delegates list / get / resend', async () => {
    const listCmd = { userId: 'u', query: {} };
    const oneCmd = { userId: 'u', deliveryId: 'd' };
    await expect(service.list(listCmd)).resolves.toEqual(['row']);
    await expect(service.get(oneCmd)).resolves.toBe('row');
    await expect(service.resend(oneCmd)).resolves.toBe('resent');
    expect(deliveries.list).toHaveBeenCalledWith(listCmd);
    expect(deliveries.get).toHaveBeenCalledWith(oneCmd);
    expect(resend.execute).toHaveBeenCalledWith(oneCmd);
  });
});
