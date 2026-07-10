export interface JwtPayload {
  sub: string; // user ID
  email: string;
  roles: string[];
  iat?: number;
  exp?: number;
}
