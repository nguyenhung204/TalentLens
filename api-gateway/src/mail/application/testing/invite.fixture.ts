// Shared fixtures for the mail use-case specs (not a test file itself).
import { InvitationComposer } from '../invitation-composer';

export const INVITE = {
  invite_id: 'inv-1',
  organization_id: 'org-1',
  campaign_id: 'camp-1',
  candidate_id: 'cand-1',
  full_name: 'Alex & Morgan',
  email: 'alex@example.com',
  campaign_title: 'Backend Engineer',
  organization_name: 'TalentLens',
  recruiter_name: 'Sam',
  token: 'invite-token',
  expires_at: new Date('2026-10-24T09:00:00.000Z'),
  language_preference: 'vi',
  reply_to: null,
};
export const INVITE_URL = 'https://app.example.com/i/invite-token';

export const config = {
  get: (key: string) =>
    key === 'PUBLIC_APP_URL' ? 'https://app.example.com/' : undefined,
};

/** tx mock that records when the callback finished (= commit point). */
export function txWith(client: unknown = { tag: 'tx' }) {
  const commit = jest.fn();
  const execute = jest.fn(async (work: (c: unknown) => Promise<unknown>) => {
    const result = await work(client);
    commit();
    return result;
  });
  return { execute, commit, client };
}

/** Mail repository mock that resolves INVITE and records the delivery it stores. */
export function mailRepo(invite: unknown = INVITE) {
  const repo = {
    findInviteDetails: jest.fn().mockResolvedValue(invite),
    upsertDelivery: jest.fn().mockResolvedValue({ id: 'del-1' }),
    createOutbox: jest.fn().mockResolvedValue(undefined),
  };
  const delivered = () =>
    (repo.upsertDelivery.mock.calls[0] as unknown[])[1] as {
      subject: string;
      body: string;
      htmlBody: string | null;
    };
  return { repo, delivered };
}

export function composerWith(tx: { execute: unknown }, repo: object) {
  return new InvitationComposer(tx as never, repo as never, config as never);
}
