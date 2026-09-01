import { IsString, IsNotEmpty, MaxLength } from 'class-validator';

export class UpdateSettingDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  value!: string;
}
