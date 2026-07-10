import {
  Controller,
  Post,
  Get,
  Param,
  Body,
  HttpCode,
  HttpStatus,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { JDService } from './jd.service';
import { CreateJobDescriptionDto } from './dto/create-jd.dto';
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

  @Get()
  @HttpCode(HttpStatus.OK)
  async list(@CurrentUser() user: JwtPayload): Promise<JobDescription[]> {
    return this.jdService.listJobDescriptions(user.sub);
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  async getById(@Param('id') id: string): Promise<JobDescription> {
    return this.jdService.getJobDescription(id);
  }
}
