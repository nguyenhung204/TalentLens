import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Client as MinioClient } from 'minio';
import { DatabaseService } from '../database';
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
    private readonly db: DatabaseService,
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
    const result = await this.db.query(
      `INSERT INTO interview_media
       (session_id, question_index, media_type, minio_path, start_ms, end_ms)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [
        sessionId,
        dto.question_index,
        dto.media_type,
        dto.minio_path,
        dto.start_ms,
        dto.end_ms,
      ],
    );
    return result.rows[0];
  }

  async createSignal(userId: string, sessionId: string, dto: CreateSignalDto) {
    await this.access.assertWriteAccess(userId, sessionId);
    if (BLOCKED_SIGNAL_TYPES.has(dto.signal_type.toLowerCase())) {
      throw new ForbiddenException(
        'Personality/confidence signals are not allowed — observable signals only',
      );
    }

    // Rate sanity: drop telemetry spam (>3 inserts / 10s for this session).
    const recent = await this.db.query(
      `SELECT COUNT(*)::int AS n FROM observable_signals
       WHERE session_id = $1 AND created_at > NOW() - INTERVAL '10 seconds'`,
      [sessionId],
    );
    if ((recent.rows[0]?.n ?? 0) >= 12) {
      // 4 signal types × 3 flushes ≈ ceiling; above that is spoof/spam.
      throw new BadRequestException('Telemetry rate limit exceeded');
    }

    const result = await this.db.query(
      `INSERT INTO observable_signals
       (session_id, question_index, signal_type, value_json)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [
        sessionId,
        dto.question_index,
        dto.signal_type,
        JSON.stringify(dto.value_json),
      ],
    );
    return result.rows[0];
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
    const media = await this.db.query(
      `SELECT * FROM interview_media WHERE session_id = $1 ORDER BY question_index, start_ms`,
      [sessionId],
    );
    const signals = await this.db.query(
      `SELECT * FROM observable_signals WHERE session_id = $1 ORDER BY question_index, created_at`,
      [sessionId],
    );
    const interrupts = await this.db.query(
      `SELECT * FROM session_interrupt_events WHERE session_id = $1 ORDER BY created_at`,
      [sessionId],
    );
    const technicalEvents = await this.db.query(
      `SELECT * FROM technical_media_events WHERE session_id = $1 ORDER BY created_at`,
      [sessionId],
    );
    const integrityReport = await this.db
      .query(`SELECT * FROM integrity_reports WHERE session_id = $1`, [
        sessionId,
      ])
      .catch(() => ({ rows: [] as unknown[] }));
    const proctoringEvents = await this.proctoring.listForReview(sessionId);
    const capture = await this.proctoring.sessionCapture(sessionId);

    // Fallback: If integrity_report is missing, synthesize one with the recorded violations
    let effectiveIntegrityReport = integrityReport.rows[0] ?? null;
    if (!effectiveIntegrityReport && interrupts.rows.length > 0) {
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
          interrupt_count: interrupts.rows.length,
          reasons: [
            ...new Set(interrupts.rows.flatMap((i) => i.reasons || [])),
          ],
        },
      };
    }
    const manifest = await this.db.query(
      `SELECT * FROM session_media_manifests WHERE session_id = $1 ORDER BY revision DESC LIMIT 1`,
      [sessionId],
    );
    const chapters = await this.db
      .query(
        `SELECT id, question_index, sentence_index, start_ms, end_ms, sentence_text, speaker
         FROM interview_sentence_chapters
         WHERE session_id = $1
         ORDER BY start_ms ASC, question_index ASC, sentence_index ASC`,
        [sessionId],
      )
      .catch(() => ({ rows: [] as unknown[] }));
    const pipRow = await this.db
      .query(
        `SELECT id, minio_path, duration_ms, status, error_message, created_at, updated_at
         FROM interview_pip_media WHERE session_id = $1`,
        [sessionId],
      )
      .catch(() => ({ rows: [] as unknown[] }));
    // Reconciliation job state: tells the review page whether a missing PiP is
    // still being rendered or failed for good (and why).
    const jobRow = await this.db
      .query(
        `SELECT status, last_error FROM rich_media_jobs WHERE session_id = $1`,
        [sessionId],
      )
      .catch(() => ({ rows: [] as unknown[] }));

    const mediaWithUrls = await Promise.all(
      media.rows.map(async (row) => {
        let playback_url: string | null = null;
        const path = String(row.minio_path ?? '');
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
    const pip = (pipRow.rows[0] as Record<string, unknown> | undefined) ?? null;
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

    const job = (jobRow.rows[0] as Record<string, unknown> | undefined) ?? null;

    const chapterRows = chapters.rows as Array<{
      question_index: number;
      sentence_index: number;
      start_ms: number;
      end_ms: number;
      sentence_text: string;
      speaker: 'ai' | 'candidate' | null;
    }>;

    const latestManifest =
      (manifest.rows[0] as { manifest?: unknown } | undefined) ?? null;
    const technicalReport = buildTechnicalReport({
      sessionId,
      proctoringEvents,
      signals: signals.rows,
      technicalEvents: technicalEvents.rows,
      captureFlags: capture.captureFlags,
      cameraChunkCount: cameraChunkCount(latestManifest?.manifest),
      recordingDurationMs:
        pip && String(pip.status) === 'ready'
          ? Number(pip.duration_ms) || null
          : null,
    });

    return {
      media: mediaWithUrls,
      signals: signals.rows,
      interrupt_events: interrupts.rows,
      technical_events: technicalEvents.rows,
      technical_report: technicalReport,
      integrity_report: effectiveIntegrityReport,
      proctoringEvents,
      captureFlags: capture.captureFlags,
      recordingStartedAt: capture.recordingStartedAt,
      manifest: manifest.rows[0] ?? null,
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
