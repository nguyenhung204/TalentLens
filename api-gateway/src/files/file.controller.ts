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
import { FileService } from './file.service';
import { ConfirmUploadDto } from './dto';
import {
  FileMetadata,
  PresignedUrlResponse,
  DownloadUrlResponse,
} from './interfaces';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';

@Controller('files')
export class FileController {
  constructor(private readonly fileService: FileService) {}

  /**
   * Request a presigned URL for uploading a CV file.
   * Returns the upload URL, file ID, and the MinIO path.
   */
  @Post('upload-url')
  @HttpCode(HttpStatus.CREATED)
  async requestUploadUrl(
    @CurrentUser() user: JwtPayload,
  ): Promise<PresignedUrlResponse> {
    return this.fileService.generateUploadUrl(user.sub);
  }

  /**
   * Confirm a successful file upload by storing metadata in PostgreSQL.
   */
  @Post('confirm-upload')
  @HttpCode(HttpStatus.CREATED)
  @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
  async confirmUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: ConfirmUploadDto,
  ): Promise<FileMetadata> {
    return this.fileService.confirmUpload(
      user.sub,
      dto.file_id,
      dto.file_size,
    );
  }

  /**
   * Get a presigned download URL for a specific file.
   * Returns 404 if file metadata doesn't exist or file is missing from MinIO.
   */
  @Get(':fileId/download-url')
  @HttpCode(HttpStatus.OK)
  async getDownloadUrl(
    @CurrentUser() user: JwtPayload,
    @Param('fileId') fileId: string,
  ): Promise<DownloadUrlResponse> {
    return this.fileService.generateDownloadUrl(user.sub, fileId);
  }

  /**
   * Get file metadata for a specific file.
   */
  @Get(':fileId')
  @HttpCode(HttpStatus.OK)
  async getFileMetadata(
    @CurrentUser() user: JwtPayload,
    @Param('fileId') fileId: string,
  ): Promise<FileMetadata> {
    return this.fileService.getFileMetadata(user.sub, fileId);
  }
}
