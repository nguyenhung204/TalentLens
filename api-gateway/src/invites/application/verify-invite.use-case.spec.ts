import { NotFoundException } from '@nestjs/common';
import { VerifyInviteUseCase } from './verify-invite.use-case';

function build(invites: Record<string, jest.Mock>) {
  return new VerifyInviteUseCase(invites as any);
}

describe('VerifyInviteUseCase', () => {
  it('expires a due invite before reading the verification view, then masks the email', async () => {
    const expiresAt = new Date(Date.now() + 60_000);
    const invites = {
      expireByTokenIfDue: jest.fn().mockResolvedValue(undefined),
      findVerificationView: jest.fn().mockResolvedValue({
        status: 'PENDING',
        expires_at: expiresAt,
        title: 'Backend engineer',
        screen_record_optional: null,
        language_preference: null,
        organization_name: 'Acme',
        email: 'candidate@example.com',
      }),
    };

    const view = await build(invites).execute('tok');

    expect(invites.expireByTokenIfDue.mock.invocationCallOrder[0]).toBeLessThan(
      invites.findVerificationView.mock.invocationCallOrder[0],
    );
    expect(invites.expireByTokenIfDue).toHaveBeenCalledWith('tok');
    expect(view).toEqual({
      status: 'PENDING',
      campaign_title: 'Backend engineer',
      organization_name: 'Acme',
      screen_recording: false,
      candidate_email_hint: 'c********@example.com',
      requires_auth: true,
      expires_at: expiresAt,
      language: 'en',
    });
  });

  it('passes through screen_recording=true and the HR language', async () => {
    const invites = {
      expireByTokenIfDue: jest.fn().mockResolvedValue(undefined),
      findVerificationView: jest.fn().mockResolvedValue({
        status: 'IN_PROGRESS',
        expires_at: new Date(),
        title: 't',
        screen_record_optional: true,
        language_preference: 'vi',
        organization_name: 'o',
        email: 'ab@x.io',
      }),
    };
    const view = await build(invites).execute('tok');
    expect(view).toMatchObject({
      screen_recording: true,
      language: 'vi',
      candidate_email_hint: 'a**@x.io',
    });
  });

  it('answers 404 "Invite not found" for an unknown token', async () => {
    const invites = {
      expireByTokenIfDue: jest.fn().mockResolvedValue(undefined),
      findVerificationView: jest.fn().mockResolvedValue(null),
    };
    await expect(build(invites).execute('nope')).rejects.toThrow(
      new NotFoundException('Invite not found'),
    );
  });
});
