import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import {
  CreateQuestionBankItemDto,
  UpdateQuestionBankItemDto,
} from './dto';
import { QuestionBankService } from './question-bank.service';

@Controller('question-bank')
@UseGuards(RolesGuard)
@Roles(Role.Admin)
export class QuestionBankController {
  constructor(private readonly questions: QuestionBankService) {}

  @Post()
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateQuestionBankItemDto,
  ) {
    return this.questions.create(user.sub, dto);
  }

  @Get()
  list(
    @CurrentUser() user: JwtPayload,
    @Query('scope') scope?: 'system' | 'organization',
    @Query('category') category?: string,
    @Query('difficulty') difficulty?: string,
    @Query('search') search?: string,
    @Query('organization_id') orgId?: string,
  ) {
    return this.questions.list(user.sub, {
      scope,
      category,
      difficulty,
      search,
      organizationId: orgId,
    });
  }

  @Get(':itemId')
  get(@CurrentUser() user: JwtPayload, @Param('itemId') itemId: string) {
    return this.questions.get(user.sub, itemId);
  }

  @Patch(':itemId')
  update(
    @CurrentUser() user: JwtPayload,
    @Param('itemId') itemId: string,
    @Body() dto: UpdateQuestionBankItemDto,
  ) {
    return this.questions.update(user.sub, itemId, dto);
  }

  @Delete(':itemId')
  remove(@CurrentUser() user: JwtPayload, @Param('itemId') itemId: string) {
    return this.questions.remove(user.sub, itemId);
  }
}
