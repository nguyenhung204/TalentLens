import { IsNotEmpty, IsNumber, IsPositive, IsUUID } from 'class-validator';

export class ConfirmUploadDto {
  @IsUUID()
  @IsNotEmpty()
  file_id: string;

  @IsNumber()
  @IsPositive()
  file_size: number;
}
