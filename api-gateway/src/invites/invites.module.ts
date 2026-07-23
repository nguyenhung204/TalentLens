import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import { RolesGuard } from '../auth/roles/roles.guard';
import { GrpcClientModule } from '../grpc-client/grpc-client.module';
import { pgPoolProvider } from '../interviews/pg.provider';
import { OutboxModule } from '../outbox';
import { InvitesController } from './invites.controller';
import { InvitesService } from './invites.service';

@Module({
  imports: [ConfigModule, AuthModule, OutboxModule, GrpcClientModule],
  controllers: [InvitesController],
  providers: [pgPoolProvider, InvitesService, RolesGuard],
})
export class InvitesModule {}
