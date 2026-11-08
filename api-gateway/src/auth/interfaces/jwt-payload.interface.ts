export interface JwtPayload {
  sub: string; // user ID
  email: string;
  roles: string[];
  session_id?: string;
  campaign_id?: string;
  candidate_id?: string;
  invite_id?: string;
  iat?: number;
  /** Issue time in ms (tokens signed before job 005 lack it). */
  iat_ms?: number;
  exp?: number;
}
