import { IsIn, IsInt, IsString, Min } from 'class-validator';

export class ReserveChunkDto {
  @IsIn(['video', 'screen', 'audio'])
  media_type!: 'video' | 'screen' | 'audio';

  @IsInt()
  @Min(0)
  question_index!: number;

  @IsInt()
  @Min(0)
  chunk_index!: number;

  @IsString()
  content_type!: string;
}
