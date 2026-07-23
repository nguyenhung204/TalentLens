export interface JwtPayload {
  sub: string; // user ID
  email: string;
  roles: string[];
  session_id?: string;
  campaign_id?: string;
  candidate_id?: string;
  invite_id?: string;
  iat?: number;
  exp?: number;
}
