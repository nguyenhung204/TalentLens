import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsString,
  MinLength,
  ValidateIf,
} from 'class-validator';

export class RegisterDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(8)
  password!: string;

  @IsIn(['candidate', 'hr'])
  account_type!: 'candidate' | 'hr';

  @IsString()
  @IsNotEmpty()
  full_name!: string;

  @ValidateIf((dto: RegisterDto) => dto.account_type === 'hr')
  @IsString()
  @IsNotEmpty()
  company_name?: string;
}
