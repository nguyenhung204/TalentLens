import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { CHUNK_MEDIA_TYPES, type ChunkMediaType } from './media-types';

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

/**
 * `/reserve-chunk` body. Media-owned copy of the interviews DTO so the
 * proctoring snapshot kind (JPEG evidence) shares the reserve/verify path.
 */
export class ReserveMediaChunkDto {
  @IsIn(CHUNK_MEDIA_TYPES)
  media_type!: ChunkMediaType;

  @IsInt()
  @Min(0)
  question_index!: number;

  @IsInt()
  @Min(0)
  chunk_index!: number;

  @IsString()
  @MaxLength(100)
  content_type!: string;
}

/** Event types a browser may report (second_voice is server-only). */
export const CLIENT_PROCTOR_EVENT_TYPES = [
  'face_missing',
  'face_unrecognized',
  'multiple_faces',
  'looking_away',
  'low_light',
  'tab_hidden',
  'window_blur',
  'fullscreen_exit',
  'mic_muted',
  'mic_ended',
  'camera_ended',
  'screen_ended',
  'copy_paste',
  'low_input_level',
  'capture_flag',
] as const;
export type ClientProctorEventType =
  (typeof CLIENT_PROCTOR_EVENT_TYPES)[number];

export const PROCTOR_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type ProctorSeverity = (typeof PROCTOR_SEVERITIES)[number];

/** 6 h of recording — far beyond any interview; rejects garbage offsets. */
export const MAX_RECORDING_OFFSET_MS = 6 * 60 * 60 * 1000;
export const MAX_PROCTOR_EVENTS_PER_REQUEST = 50;

export class ProctorEventDto {
  /** Client episode id (idempotency key). No ':' — reserved for server keys. */
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,64}$/)
  clientEventId!: string;

  @IsIn(CLIENT_PROCTOR_EVENT_TYPES)
  type!: ClientProctorEventType;

  /** Accepted for compatibility; the server stores the canonical severity. */
  @IsIn(PROCTOR_SEVERITIES)
  severity!: ProctorSeverity;

  @IsInt()
  @Min(0)
  @Max(MAX_RECORDING_OFFSET_MS)
  startedAtMs!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_RECORDING_OFFSET_MS)
  endedAtMs?: number;

  @IsISO8601()
  occurredAt!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  questionIndex?: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  evidenceObjectKey?: string;

  @IsOptional()
  @IsObject()
  meta?: Record<string, unknown>;
}

export class ProctorEventsBatchDto {
  /** Wall clock when the camera MediaRecorder started (recording epoch). */
  @IsOptional()
  @IsISO8601()
  recordingStartedAt?: string;

  @IsArray()
  @ArrayMaxSize(MAX_PROCTOR_EVENTS_PER_REQUEST)
  @ValidateNested({ each: true })
  @Type(() => ProctorEventDto)
  events!: ProctorEventDto[];
}
