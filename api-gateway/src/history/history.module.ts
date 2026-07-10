import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HistoryController } from './history.controller';
import { HistoryService } from './history.service';
import { pgPoolProvider } from './pg.provider';

@Module({
  imports: [ConfigModule],
  controllers: [HistoryController],
  providers: [pgPoolProvider, HistoryService],
  exports: [HistoryService],
})
export class HistoryModule {}
