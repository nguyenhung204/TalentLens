import {
  IsArray,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export class InterruptSessionDto {
  @IsArray()
  @IsString({ each: true })
  reasons!: string[];

  @IsInt()
  @Min(0)
  question_index!: number;

  @IsOptional()
  @IsObject()
  client_metadata?: Record<string, unknown>;
}
