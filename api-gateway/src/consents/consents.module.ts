import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { pgPoolProvider } from '../interviews/pg.provider';
import { ConsentsController } from './consents.controller';
import { ConsentsService } from './consents.service';

@Module({
  imports: [ConfigModule],
  controllers: [ConsentsController],
  providers: [pgPoolProvider, ConsentsService],
})
export class ConsentsModule {}
