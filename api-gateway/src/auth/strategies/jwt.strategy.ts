import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, ExtractJwt } from 'passport-jwt';
import { extractAccessTokenFromCookie } from '../auth-cookies';
import { JwtService } from '../jwt.service';
import { JwtPayload } from '../interfaces/index';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(private readonly jwtService: JwtService) {
    super({
      // Browsers authenticate with the httpOnly cookie; the Bearer header is
      // kept for server-to-server callers (SSR PDF rendering, health probes).
      jwtFromRequest: ExtractJwt.fromExtractors([
        extractAccessTokenFromCookie,
        ExtractJwt.fromAuthHeaderAsBearerToken(),
      ]),
      ignoreExpiration: false,
      secretOrKey: jwtService.getPublicKey(),
      algorithms: ['RS256'],
    });
  }

  validate(payload: JwtPayload): JwtPayload {
    if (!payload.sub || !payload.email || !payload.roles) {
      throw new UnauthorizedException('Invalid token payload');
    }
    return payload;
  }
}
