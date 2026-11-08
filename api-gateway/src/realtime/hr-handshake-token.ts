import type { Socket } from 'socket.io';
import { ACCESS_TOKEN_COOKIE, parseCookieHeader } from '../auth/auth-cookies';

/** Access token of a socket handshake: httpOnly cookie, `auth.token`, then Bearer header. */
export function extractHandshakeToken(client: Socket): string | null {
  const cookieToken = parseCookieHeader(client.handshake.headers?.cookie)[
    ACCESS_TOKEN_COOKIE
  ];
  if (cookieToken) return cookieToken;
  const authToken = client.handshake.auth?.token;
  if (typeof authToken === 'string' && authToken) return authToken;
  const header = client.handshake.headers?.authorization;
  if (typeof header === 'string') {
    const [scheme, token] = header.split(' ');
    if (scheme === 'Bearer' && token) return token;
  }
  return null;
}
