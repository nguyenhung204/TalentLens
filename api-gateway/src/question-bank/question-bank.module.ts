import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RolesGuard } from '../auth/roles/roles.guard';
import { pgPoolProvider } from '../interviews/pg.provider';
import { QuestionBankController } from './question-bank.controller';
import { QuestionBankService } from './question-bank.service';

@Module({
  imports: [ConfigModule],
  controllers: [QuestionBankController],
  providers: [pgPoolProvider, QuestionBankService, RolesGuard],
})
export class QuestionBankModule {}
