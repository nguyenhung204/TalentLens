import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RolesGuard } from '../auth/roles/roles.guard';
import { pgPoolProvider } from '../interviews/pg.provider';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';

@Module({
  imports: [ConfigModule],
  controllers: [OrganizationsController],
  providers: [pgPoolProvider, OrganizationsService, RolesGuard],
  exports: [OrganizationsService],
})
export class OrganizationsModule {}
