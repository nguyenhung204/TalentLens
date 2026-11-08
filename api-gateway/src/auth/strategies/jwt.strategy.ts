import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, ExtractJwt } from 'passport-jwt';
import { extractAccessTokenFromCookie } from '../auth-cookies';
import { JwtService } from '../jwt.service';
import { TokenRevocationService } from '../token-revocation.service';
import { JwtPayload } from '../interfaces/index';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private readonly jwtService: JwtService,
    private readonly tokenRevocation: TokenRevocationService,
  ) {
    super({
      // Browsers authenticate with the httpOnly cookie; the Bearer header is
      // kept for server-to-server callers and health probes.
      jwtFromRequest: ExtractJwt.fromExtractors([
        extractAccessTokenFromCookie,
        ExtractJwt.fromAuthHeaderAsBearerToken(),
      ]),
      ignoreExpiration: false,
      secretOrKey: jwtService.getPublicKey(),
      algorithms: ['RS256'],
    });
  }

  async validate(payload: JwtPayload): Promise<JwtPayload> {
    if (!payload.sub || !payload.email || !payload.roles) {
      throw new UnauthorizedException('Invalid token payload');
    }
    // Lock / role change revokes tokens issued before it (one Redis GET).
    if (await this.tokenRevocation.isRevoked(payload)) {
      throw new UnauthorizedException('Session revoked');
    }
    return payload;
  }
}
