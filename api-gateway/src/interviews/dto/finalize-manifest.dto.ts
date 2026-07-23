import { IsArray, IsInt, IsObject, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

class ManifestChunkDto {
  @IsInt()
  @Min(0)
  chunk_index!: number;

  @IsInt()
  @Min(0)
  question_index!: number;
}

export class FinalizeManifestDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ManifestChunkDto)
  chunks!: ManifestChunkDto[];

  @IsObject()
  summary!: Record<string, unknown>;
}
