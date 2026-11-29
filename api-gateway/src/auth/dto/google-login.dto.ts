import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class GoogleLoginDto {
  /** Google ID token (`credential` from Google Identity Services). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(8192)
  credential!: string;
}
