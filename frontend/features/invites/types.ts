/** Invite verification response. The scoped session token never appears here. */
export interface InviteInfo {
  status: string;
  campaign_title: string;
  organization_name?: string;
  screen_recording?: boolean;
  candidate_email_hint: string;
  expires_at: string;
  /** HR-selected interview language from the campaign. */
  language?: string;
}

/** Successful claim response; the session credential is an httpOnly cookie. */
export interface ClaimResult {
  session_id: string;
  resume: boolean;
  language?: string;
  has_consent?: boolean;
  consent_accepted_at?: string | null;
}

export type InviteStep =
  | 'verify'
  | 'login'
  | 'claim'
  | 'consent'
  | 'device'
  | 'ready';

export const INVITE_FLOW_STEPS: InviteStep[] = [
  'claim',
  'consent',
  'device',
  'ready',
];

export type ClaimInviteOutcome =
  | { kind: 'ok'; result: ClaimResult }
  | { kind: 'unauthorized' }
  | { kind: 'gone' }
  | { kind: 'failed' };

export interface ConsentInput {
  session_id: string;
  mic: boolean;
  camera: boolean;
  screen: boolean;
  llm_processing: boolean;
  retention_days: number;
}
