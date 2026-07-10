import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsArray,
  IsInt,
  Min,
  Max,
  Matches,
  MaxLength,
} from 'class-validator';

export class CreateProfileDto {
  @IsString()
  @IsNotEmpty({ message: 'full_name is required' })
  @MaxLength(255)
  full_name!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9\s\-().]{7,50}$/, {
    message: 'phone must be a valid phone number format',
  })
  phone?: string;

  @IsOptional()
  @IsString()
  bio?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  skills?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  experience_years?: number;
}
