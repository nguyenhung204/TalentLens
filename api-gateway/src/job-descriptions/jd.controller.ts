import {
  Controller,
  Post,
  Get,
  Patch,
  Param,
  Body,
  HttpCode,
  HttpStatus,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { JDService } from './jd.service';
import { CreateJobDescriptionDto, UpdateJobDescriptionDto } from './dto';
import { JobDescription } from './interfaces/job-description.interface';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';

@Controller('job-descriptions')
export class JDController {
  constructor(private readonly jdService: JDService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateJobDescriptionDto,
  ): Promise<JobDescription> {
    return this.jdService.createJobDescription(user.sub, dto);
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  async update(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: UpdateJobDescriptionDto,
  ): Promise<JobDescription> {
    return this.jdService.updateJobDescription(user.sub, id, dto);
  }

  @Get()
  @HttpCode(HttpStatus.OK)
  async list(@CurrentUser() user: JwtPayload): Promise<JobDescription[]> {
    return this.jdService.listJobDescriptions(user.sub);
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  async getById(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<JobDescription> {
    return this.jdService.getJobDescriptionForUser(id, user.sub, user.roles);
  }
}
