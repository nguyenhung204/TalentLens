import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export class RequestMediaUploadDto {
  @IsIn(['video', 'screen', 'audio'])
  media_type!: 'video' | 'screen' | 'audio';

  @IsInt()
  @Min(0)
  question_index!: number;
}

export class CreateSegmentDto {
  @IsInt()
  @Min(0)
  question_index!: number;

  @IsIn(['video', 'screen', 'audio'])
  media_type!: 'video' | 'screen' | 'audio';

  @IsString()
  minio_path!: string;

  @IsInt()
  @Min(0)
  start_ms!: number;

  @IsInt()
  @Min(0)
  end_ms!: number;
}

export class CreateSignalDto {
  @IsInt()
  @Min(0)
  question_index!: number;

  /** Observable only — e.g. face_in_frame_ratio, silence_ratio, looking_away_ms */
  @IsString()
  signal_type!: string;

  @IsObject()
  value_json!: Record<string, unknown>;
}
