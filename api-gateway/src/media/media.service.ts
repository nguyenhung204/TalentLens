import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Client as MinioClient } from 'minio';
import { InterviewMediaRepository, MediaReviewRepository } from '../database';
import { MINIO_CLIENT, MINIO_PRESIGN_CLIENT } from '../files/minio.provider';
import { verifyUploadedObject } from '../files/uploaded-object';
import { CreateSegmentDto, CreateSignalDto } from './dto';
import { MediaSessionAccess } from './media-session-access.service';
import { MEDIA_CHUNK_UPLOAD_POLICY } from './media-types';
import { ProctoringEventsService } from './proctoring-events.service';
import { buildTechnicalReport } from './technical-report';

const BUCKET = 'interview-platform';
/** Presigned GET lifetime: long enough for an HR review sitting; the player
 * refetches the bundle on a media error if a link still expires mid-review. */
const EXPIRY = 2 * 60 * 60;

/** Disallowed personality/confidence signal types — observable only. */
const BLOCKED_SIGNAL_TYPES = new Set([
  'confidence',
  'confidence_score',
  'personality',
  'anxiety',
  'honesty',
  'trustworthiness',
]);

/** Session media read model (HR review) plus segment/signal writes. */
@Injectable()
export class MediaService {
  constructor(
    private readonly mediaRepo: InterviewMediaRepository,
    private readonly review: MediaReviewRepository,
    private readonly access: MediaSessionAccess,
    @Inject(MINIO_CLIENT) private readonly minio: MinioClient,
    @Inject(MINIO_PRESIGN_CLIENT)
    private readonly presignClient: MinioClient,
    private readonly proctoring: ProctoringEventsService,
  ) {}

  async createSegment(
    userId: string,
    sessionId: string,
    dto: CreateSegmentDto,
  ) {
    await this.access.assertWriteAccess(userId, sessionId);
    // The path is client-supplied: it must point into this session's prefix
    // and at an object that really exists and satisfies the media policy.
    const sessionPrefix = `s3://${BUCKET}/sessions/${sessionId}/`;
    if (
      !dto.minio_path.startsWith(sessionPrefix) ||
      dto.minio_path.includes('..')
    ) {
      throw new BadRequestException('minio_path is outside this session');
    }
    await verifyUploadedObject(
      this.minio,
      BUCKET,
      dto.minio_path.slice(`s3://${BUCKET}/`.length),
      MEDIA_CHUNK_UPLOAD_POLICY,
    );
    return this.mediaRepo.insertSegment({
      sessionId,
      questionIndex: dto.question_index,
      mediaType: dto.media_type,
      minioPath: dto.minio_path,
      startMs: dto.start_ms,
      endMs: dto.end_ms,
    });
  }

  async createSignal(userId: string, sessionId: string, dto: CreateSignalDto) {
    await this.access.assertWriteAccess(userId, sessionId);
    if (BLOCKED_SIGNAL_TYPES.has(dto.signal_type.toLowerCase())) {
      throw new ForbiddenException(
        'Personality/confidence signals are not allowed — observable signals only',
      );
    }

    // Rate sanity: drop telemetry spam (>3 inserts / 10s for this session).
    const recent = await this.review.countSignalsInLast10Seconds(sessionId);
    if (recent >= 12) {
      // 4 signal types × 3 flushes ≈ ceiling; above that is spoof/spam.
      throw new BadRequestException('Telemetry rate limit exceeded');
    }

    return this.review.insertSignal({
      sessionId,
      questionIndex: dto.question_index,
      signalType: dto.signal_type,
      valueJson: JSON.stringify(dto.value_json),
    });
  }

  async listForSession(
    userId: string,
    sessionId: string,
    viewer: { platformAdmin?: boolean } = {},
  ) {
    const session = await this.access.assertReadAccess(
      userId,
      sessionId,
      viewer,
    );
    const media = await this.mediaRepo.listBySession(sessionId);
    const signals = await this.review.listSignals(sessionId);
    const interrupts = await this.review.listInterruptEvents(sessionId);
    const technicalEvents = await this.review.listTechnicalEvents(sessionId);
    const integrityReport = await this.review.findIntegrityReport(sessionId);
    const proctoringEvents = await this.proctoring.listForReview(sessionId);
    const capture = await this.proctoring.sessionCapture(sessionId);

    // Fallback: If integrity_report is missing, synthesize one with the recorded violations
    let effectiveIntegrityReport = integrityReport ?? null;
    if (!effectiveIntegrityReport && interrupts.length > 0) {
      const isForfeited = session.status === 'forfeited';
      effectiveIntegrityReport = {
        session_id: sessionId,
        final_trust_score: isForfeited ? 0.0 : 0.75,
        integrity_tag: isForfeited ? 'RED' : 'YELLOW',
        action_taken: isForfeited
          ? 'SESSION_FORFEITED'
          : 'FLAGGED_FOR_HR_REVIEW',
        vision_telemetry: {},
        voice_biometrics: {},
        behavioral_cadence: {},
        scorecard: {
          interrupt_count: interrupts.length,
          reasons: [...new Set(interrupts.flatMap((i) => i.reasons || []))],
        },
      };
    }
    const manifest = await this.review.findLatestManifest(sessionId);
    const chapters = await this.review.listSentenceChapters(sessionId);
    const pipRow = await this.review.findPipMedia(sessionId);
    // Reconciliation job state: tells the review page whether a missing PiP is
    // still being rendered or failed for good (and why).
    const jobRow = await this.review.findRichMediaJob(sessionId);

    const mediaWithUrls = await Promise.all(
      media.map(async (row) => {
        let playback_url: string | null = null;
        const path = typeof row.minio_path === 'string' ? row.minio_path : '';
        if (path.startsWith(`s3://${BUCKET}/`)) {
          const objectName = path.slice(`s3://${BUCKET}/`.length);
          try {
            const signed = await this.presignClient.presignedGetObject(
              BUCKET,
              objectName,
              EXPIRY,
            );
            playback_url = signed;
          } catch {
            playback_url = null;
          }
        }
        return { ...row, playback_url };
      }),
    );

    let pip_playback_url: string | null = null;
    const pip = (pipRow as Record<string, unknown> | null) ?? null;
    if (pip && String(pip.status) === 'ready') {
      const path = typeof pip.minio_path === 'string' ? pip.minio_path : '';
      if (path.startsWith(`s3://${BUCKET}/`)) {
        const objectName = path.slice(`s3://${BUCKET}/`.length);
        try {
          pip_playback_url = await this.presignClient.presignedGetObject(
            BUCKET,
            objectName,
            EXPIRY,
          );
        } catch {
          pip_playback_url = null;
        }
      }
    }

    const job = (jobRow as Record<string, unknown> | null) ?? null;

    const chapterRows = chapters as Array<{
      question_index: number;
      sentence_index: number;
      start_ms: number;
      end_ms: number;
      sentence_text: string;
      speaker: 'ai' | 'candidate' | null;
    }>;

    const latestManifest = (manifest as { manifest?: unknown } | null) ?? null;
    const technicalReport = buildTechnicalReport({
      sessionId,
      proctoringEvents,
      signals,
      technicalEvents,
      captureFlags: capture.captureFlags,
      cameraChunkCount: cameraChunkCount(latestManifest?.manifest),
      recordingDurationMs:
        pip && String(pip.status) === 'ready'
          ? Number(pip.duration_ms) || null
          : null,
    });

    return {
      media: mediaWithUrls,
      signals,
      interrupt_events: interrupts,
      technical_events: technicalEvents,
      technical_report: technicalReport,
      integrity_report: effectiveIntegrityReport,
      proctoringEvents,
      captureFlags: capture.captureFlags,
      recordingStartedAt: capture.recordingStartedAt,
      manifest: manifest ?? null,
      pip_media: pip ? { ...pip, playback_url: pip_playback_url } : null,
      pip_playback_url,
      rich_media_status: typeof job?.status === 'string' ? job.status : null,
      pip_error: pipError(pip, job),
      chapters: chapterRows,
      sentence_transcript: chapterRows.map((c) => ({
        question_index: c.question_index,
        sentence_index: c.sentence_index,
        start_ms: c.start_ms,
        end_ms: c.end_ms,
        text: c.sentence_text,
        speaker: c.speaker ?? null,
      })),
      disclaimer:
        'Observable signals only — not a judgment of personality or confidence.',
    };
  }
}

/** Failure reason for an unavailable recording (PiP row first, then job). */
function pipError(
  pip: Record<string, unknown> | null,
  job: Record<string, unknown> | null,
): string | null {
  const fromPip =
    typeof pip?.error_message === 'string' ? pip.error_message : '';
  const fromJob = typeof job?.last_error === 'string' ? job.last_error : '';
  const reason = (fromPip || fromJob).trim();
  return reason ? reason.slice(0, 500) : null;
}

/** Camera chunks in a finalized manifest; null while no manifest exists. */
function cameraChunkCount(manifest: unknown): number | null {
  const chunks = (manifest as { chunks?: unknown } | null | undefined)?.chunks;
  if (!Array.isArray(chunks)) return null;
  return chunks.filter(
    (chunk) => (chunk as { media_type?: unknown })?.media_type === 'video',
  ).length;
}
