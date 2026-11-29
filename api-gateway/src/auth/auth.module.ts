import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PassportModule } from '@nestjs/passport';
import { APP_GUARD } from '@nestjs/core';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { GoogleIdTokenVerifier } from './google-id-token.verifier';
import { GoogleSignInUseCase } from './google-sign-in.use-case';
import { JwtService } from './jwt.service';
import { RefreshTokenStore } from './refresh-token.store';
import { PasswordResetTokenStore } from './password-reset-token.store';
import { TokenRevocationService } from './token-revocation.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

@Module({
  imports: [
    ConfigModule.forRoot(),
    PassportModule.register({ defaultStrategy: 'jwt' }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    GoogleIdTokenVerifier,
    GoogleSignInUseCase,
    JwtService,
    RefreshTokenStore,
    PasswordResetTokenStore,
    TokenRevocationService,
    JwtStrategy,
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
  ],
  exports: [AuthService, JwtService, RefreshTokenStore, TokenRevocationService],
})
export class AuthModule {}
