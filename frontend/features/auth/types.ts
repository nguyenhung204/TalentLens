/** Authenticated identity returned by the cookie-backed session endpoints. */
export interface SessionUser {
  id: string;
  email: string;
  roles: string[];
}

/** Deliberately limited client-side view of the authenticated identity. */
export interface AuthUser {
  email: string;
  roles: string[];
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface RegisterInput {
  email: string;
  password: string;
  account_type: 'candidate' | 'hr';
  full_name: string;
  company_name?: string;
}
