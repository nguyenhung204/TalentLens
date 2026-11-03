import {
  Controller,
  Post,
  Get,
  Query,
  Param,
  Body,
  HttpCode,
  HttpStatus,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { CvService } from './cv.service';
import { pageParam } from '../common/page-param';
import { RequestUploadDto, ConfirmCvUploadDto } from './dto';
import { CvDocument, CvUploadResponse } from './interfaces';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';

@Controller('cv')
export class CvController {
  constructor(private readonly cvService: CvService) {}

  /**
   * Request a presigned URL for uploading a CV file.
   * Validates file format (PDF only) and size (max 10MB) before generating URL.
   */
  @Post('upload-url')
  @HttpCode(HttpStatus.CREATED)
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  async requestUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: RequestUploadDto,
  ): Promise<CvUploadResponse> {
    return this.cvService.requestUpload(user.sub, dto.filename, dto.file_size);
  }

  /**
   * Confirm a CV upload after the client has uploaded the file to MinIO.
   * Stores metadata and publishes cv.uploaded event via transactional outbox.
   */
  @Post('confirm-upload')
  @HttpCode(HttpStatus.CREATED)
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  async confirmUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: ConfirmCvUploadDto,
  ): Promise<CvDocument> {
    return this.cvService.confirmUpload(
      user.sub,
      dto.file_id,
      dto.file_size,
      dto.original_filename,
    );
  }

  /**
   * Get a specific CV document by ID.
   */
  @Get(':fileId')
  @HttpCode(HttpStatus.OK)
  async getCvDocument(
    @CurrentUser() user: JwtPayload,
    @Param('fileId') fileId: string,
  ): Promise<CvDocument> {
    return this.cvService.getCvDocument(user.sub, fileId);
  }

  /**
   * List all CV documents for the authenticated user.
   */
  @Get()
  @HttpCode(HttpStatus.OK)
  async listCvDocuments(
    @CurrentUser() user: JwtPayload,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<CvDocument[]> {
    return this.cvService.listCvDocuments(user.sub, {
      limit: pageParam(limit),
      offset: pageParam(offset),
    });
  }
}
