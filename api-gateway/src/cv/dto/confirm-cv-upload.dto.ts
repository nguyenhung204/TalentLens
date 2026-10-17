import {
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { MAX_CV_UPLOAD_BYTES } from '../../files/uploaded-object';

/**
 * DTO for confirming a CV upload after the client has uploaded to MinIO.
 * Validates file ID and size constraints.
 */
export class ConfirmCvUploadDto {
  @IsUUID()
  @IsNotEmpty()
  file_id: string;

  @IsNumber()
  @Min(1, { message: 'File size must be at least 1 byte' })
  @Max(MAX_CV_UPLOAD_BYTES, { message: 'File size must not exceed 10MB' })
  file_size: number;

  @IsOptional()
  @IsString()
  original_filename?: string;
}
