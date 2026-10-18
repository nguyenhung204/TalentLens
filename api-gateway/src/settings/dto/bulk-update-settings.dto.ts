import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNotEmpty,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class BulkSettingEntryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  key!: string;

  @IsString()
  @MaxLength(2000)
  value!: string;
}

export class BulkUpdateSettingsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => BulkSettingEntryDto)
  settings!: BulkSettingEntryDto[];
}
