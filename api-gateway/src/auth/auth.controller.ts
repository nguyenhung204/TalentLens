import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { assertTrustedCookieOrigin } from '../common/cookie-csrf';
import { AuthService } from './auth.service';
import { GoogleSignInUseCase } from './google-sign-in.use-case';
import {
  REFRESH_TOKEN_COOKIE,
  clearAuthCookies,
  readCookie,
  setAccessTokenCookie,
  setRefreshTokenCookie,
} from './auth-cookies';
import { CurrentUser, Public } from './decorators/index';
import {
  ForgotPasswordDto,
  GoogleLoginDto,
  LoginDto,
  RegisterDto,
  ResetPasswordDto,
} from './dto/index';
import type { AuthResult, AuthUser, JwtPayload } from './interfaces/index';
import { JwtService } from './jwt.service';
import { RouteThrottle } from '../rate-limit/route-throttle.guard';

/**
 * Tokens never reach the response body — they are written as httpOnly cookies
 * so the browser stores them out of reach of JavaScript.
 */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly googleSignIn: GoogleSignInUseCase,
  ) {}

  @Public()
  @Post('register')
  @RouteThrottle({
    name: 'auth-register',
    limit: 10,
    windowSeconds: 60,
    by: 'ip',
  })
  @HttpCode(HttpStatus.CREATED)
  async register(
    @Body() registerDto: RegisterDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: AuthUser }> {
    return this.completeAuth(await this.authService.register(registerDto), res);
  }

  @Public()
  @Post('login')
  @RouteThrottle({
    name: 'auth-login',
    limit: 20,
    windowSeconds: 60,
    by: 'ip+email',
  })
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() loginDto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: AuthUser }> {
    return this.completeAuth(
      await this.authService.login(loginDto.email, loginDto.password),
      res,
    );
  }

  /** Tells the login page whether (and with which client id) to show Google. */
  @Public()
  @Get('google/config')
  googleConfig(): { enabled: boolean; clientId: string | null } {
    return this.googleSignIn.publicConfig();
  }

  @Public()
  @Post('google')
  @RouteThrottle({
    name: 'auth-google',
    limit: 20,
    windowSeconds: 60,
    by: 'ip',
  })
  @HttpCode(HttpStatus.OK)
  async google(
    @Body() dto: GoogleLoginDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: AuthUser }> {
    return this.completeAuth(
      await this.googleSignIn.execute(dto.credential),
      res,
    );
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: AuthUser }> {
    assertTrustedCookieOrigin(req);
    const refreshToken = readCookie(req, REFRESH_TOKEN_COOKIE);
    try {
      return this.completeAuth(
        await this.authService.refreshAccessToken(refreshToken ?? ''),
        res,
      );
    } catch (error) {
      // A rejected refresh means the session is unrecoverable — drop the
      // cookies so the browser stops replaying a dead token.
      clearAuthCookies(res, this.configService);
      throw error;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    assertTrustedCookieOrigin(req);
    await this.authService.logout(readCookie(req, REFRESH_TOKEN_COOKIE));
    clearAuthCookies(res, this.configService);
  }

  @Public()
  @Post('forgot-password')
  @RouteThrottle({
    name: 'auth-forgot-password',
    limit: 5,
    windowSeconds: 900,
    by: 'ip+email',
  })
  @HttpCode(HttpStatus.NO_CONTENT)
  async forgotPassword(@Body() dto: ForgotPasswordDto): Promise<void> {
    await this.authService.requestPasswordReset(dto.email);
  }

  @Public()
  @Post('reset-password')
  @RouteThrottle({
    name: 'auth-reset-password',
    limit: 10,
    windowSeconds: 900,
    by: 'ip',
  })
  @HttpCode(HttpStatus.NO_CONTENT)
  async resetPassword(@Body() dto: ResetPasswordDto): Promise<void> {
    await this.authService.resetPassword(dto.token, dto.password);
  }

  /** Lets the browser recover its session without ever reading a token. */
  @Get('me')
  @HttpCode(HttpStatus.OK)
  me(@CurrentUser() user: JwtPayload): { user: AuthUser } {
    return {
      user: { id: user.sub, email: user.email, roles: user.roles },
    };
  }

  private completeAuth(
    { tokens, user }: AuthResult,
    res: Response,
  ): { user: AuthUser } {
    setAccessTokenCookie(
      res,
      this.configService,
      tokens.accessToken,
      this.jwtService.accessTtlSeconds,
    );
    setRefreshTokenCookie(
      res,
      this.configService,
      tokens.refreshToken,
      this.authService.refreshTtlSeconds,
    );
    return { user };
  }
}
