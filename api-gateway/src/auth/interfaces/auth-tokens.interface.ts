export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

/** Safe user projection returned to clients — never contains tokens. */
export interface AuthUser {
  id: string;
  email: string;
  roles: string[];
}

/**
 * Result of an authentication step: tokens go out as httpOnly cookies,
 * the user is what the client actually receives in the response body.
 */
export interface AuthResult {
  tokens: AuthTokens;
  user: AuthUser;
}
