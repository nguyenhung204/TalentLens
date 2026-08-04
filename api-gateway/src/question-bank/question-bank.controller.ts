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
export class QuestionBankController {
  constructor(private readonly questions: QuestionBankService) {}

  @Post()
  @Roles(Role.Admin)
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateQuestionBankItemDto,
  ) {
    return this.questions.create(user.sub, dto);
  }

  @Get()
  @Roles(Role.Admin, Role.Recruiter)
  list(
    @CurrentUser() user: JwtPayload,
    @Query('scope') scope?: 'system' | 'organization',
    @Query('category') category?: string,
    @Query('difficulty') difficulty?: string,
    @Query('search') search?: string,
    @Query('tag') tag?: string,
    @Query('hr_group') hrGroup?: string,
    @Query('organization_id') orgId?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string,
  ) {
    return this.questions.list(user.sub, {
      scope,
      category,
      difficulty,
      search,
      tag,
      hrGroup,
      organizationId: orgId,
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
    });
  }

  @Get('facets')
  @Roles(Role.Admin, Role.Recruiter)
  facets(
    @CurrentUser() user: JwtPayload,
    @Query('scope') scope?: 'system' | 'organization',
    @Query('hr_group') hrGroup?: string,
    @Query('organization_id') orgId?: string,
  ) {
    return this.questions.facets(user.sub, {
      scope,
      hrGroup,
      organizationId: orgId,
    });
  }

  @Get(':itemId')
  @Roles(Role.Admin, Role.Recruiter)
  get(@CurrentUser() user: JwtPayload, @Param('itemId') itemId: string) {
    return this.questions.get(user.sub, itemId);
  }

  @Patch(':itemId')
  @Roles(Role.Admin)
  update(
    @CurrentUser() user: JwtPayload,
    @Param('itemId') itemId: string,
    @Body() dto: UpdateQuestionBankItemDto,
  ) {
    return this.questions.update(user.sub, itemId, dto);
  }

  @Delete(':itemId')
  @Roles(Role.Admin)
  remove(@CurrentUser() user: JwtPayload, @Param('itemId') itemId: string) {
    return this.questions.remove(user.sub, itemId);
  }
}
