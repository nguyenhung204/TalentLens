/**
 * STUB: Email invite delivery.
 * Logs the payload instead of sending SMTP/SES.
 * Replace with a real provider before production.
 */
export function sendInviteEmailStub(payload: {
  to: string;
  candidateName: string;
  campaignTitle: string;
  inviteUrl: string;
  expiresAt: string;
}): void {
  // STUB — do not treat as delivered
  // eslint-disable-next-line no-console
  console.log(
    `[STUB EmailInvite/TalentLens] to=${payload.to} campaign="${payload.campaignTitle}" url=${payload.inviteUrl} expires=${payload.expiresAt}`,
  );
}
