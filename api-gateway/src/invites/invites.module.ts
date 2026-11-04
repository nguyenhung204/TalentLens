import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import { RolesGuard } from '../auth/roles/roles.guard';
import { GrpcClientModule } from '../grpc-client/grpc-client.module';
import { OutboxModule } from '../outbox';
import { MailModule } from '../mail/mail.module';
import { InvitesController } from './invites.controller';
import { InvitesService } from './invites.service';
import { ClaimInviteUseCase } from './application/claim-invite.use-case';
import { GenerateInviteUseCase } from './application/generate-invite.use-case';
import { RevokeInviteUseCase } from './application/revoke-invite.use-case';
import { VerifyInviteUseCase } from './application/verify-invite.use-case';

@Module({
  imports: [
    ConfigModule,
    AuthModule,
    OutboxModule,
    GrpcClientModule,
    MailModule,
  ],
  controllers: [InvitesController],
  providers: [
    InvitesService,
    GenerateInviteUseCase,
    VerifyInviteUseCase,
    ClaimInviteUseCase,
    RevokeInviteUseCase,
  ],
})
export class InvitesModule {}
