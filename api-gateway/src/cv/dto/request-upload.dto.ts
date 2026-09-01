import {
  IsNotEmpty,
  IsString,
  Matches,
  IsNumber,
  Max,
  Min,
} from 'class-validator';

/**
 * DTO for requesting a presigned upload URL.
 * Validates that the file is PDF and within size limits before generating the URL.
 */
export class RequestUploadDto {
  @IsString()
  @IsNotEmpty()
  @Matches(/\.pdf$/i, { message: 'Only PDF files are accepted' })
  filename: string;

  @IsNumber()
  @Min(1, { message: 'File size must be at least 1 byte' })
  @Max(10 * 1024 * 1024, { message: 'File size must not exceed 10MB' })
  file_size: number;
}
