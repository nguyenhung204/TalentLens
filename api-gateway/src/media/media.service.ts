import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { Client as MinioClient } from 'minio';
import { randomUUID } from 'crypto';
import { DatabaseService, InterviewLifecycleRepository } from '../database';
import { OutboxService } from '../outbox/outbox.service';
import { MINIO_CLIENT, MINIO_PRESIGN_CLIENT } from '../files/minio.provider';
import {
  CreateSegmentDto,
  CreateSignalDto,
  RequestMediaUploadDto,
} from './dto';
import {
  ReserveChunkDto,
  VerifyChunkDto,
  FinalizeManifestDto,
} from '../interviews/dto';

const BUCKET = 'interview-platform';
const EXPIRY = 900;

/** Disallowed personality/confidence signal types — observable only. */
const BLOCKED_SIGNAL_TYPES = new Set([
  'confidence',
  'confidence_score',
  'personality',
  'anxiety',
  'honesty',
  'trustworthiness',
]);

@Injectable()
export class MediaService {
  constructor(
    private readonly db: DatabaseService,
    private readonly lifecycle: InterviewLifecycleRepository,
    private readonly outbox: OutboxService,
    @Inject(MINIO_CLIENT) private readonly minio: MinioClient,
    @Inject(MINIO_PRESIGN_CLIENT)
    private readonly presignClient: MinioClient,
  ) {}

  private async assertSessionWriteAccess(userId: string, sessionId: string) {
    const result = await this.db.query(
      `SELECT s.id, s.user_id FROM interview_sessions s WHERE s.id = $1`,
      [sessionId],
    );
    if (!result.rows[0]) throw new NotFoundException('Session not found');
    if (result.rows[0].user_id !== userId) {
      throw new ForbiddenException(
        'Only the candidate can upload session media',
      );
    }
    return result.rows[0];
  }

  private async assertSessionAccess(userId: string, sessionId: string) {
    const result = await this.db.query(
      `SELECT s.id, s.user_id, s.campaign_id, s.status
       FROM interview_sessions s WHERE s.id = $1`,
      [sessionId],
    );
    if (!result.rows[0]) throw new NotFoundException('Session not found');
    const session = result.rows[0];
    if (session.user_id === userId) return session;

    // HR member of campaign org
    if (session.campaign_id) {
      const hr = await this.db.query(
        `SELECT 1 FROM campaigns c
         JOIN organization_members om ON om.org_id = c.organization_id
         WHERE c.id = $1 AND om.user_id = $2`,
        [session.campaign_id, userId],
      );
      if (hr.rows[0]) return session;
    }
    throw new ForbiddenException('No access to this session media');
  }

  async requestUploadUrl(
    userId: string,
    sessionId: string,
    dto: RequestMediaUploadDto,
  ) {
    await this.assertSessionWriteAccess(userId, sessionId);
    const fileId = randomUUID();
    const objectName = `sessions/${sessionId}/q${dto.question_index}/${dto.media_type}-${fileId}.webm`;
    const signed = await this.presignClient.presignedPutObject(
      BUCKET,
      objectName,
      EXPIRY,
    );
    return {
      upload_url: signed,
      minio_path: `s3://${BUCKET}/${objectName}`,
      expires_in_seconds: EXPIRY,
    };
  }

  /** Reserve a chunk upload slot — server assigns minio_path, client must verify after PUT. */
  async reserveChunk(userId: string, sessionId: string, dto: ReserveChunkDto) {
    await this.assertSessionWriteAccess(userId, sessionId);
    const reservationId = randomUUID();
    const objectName = `sessions/${sessionId}/${dto.media_type}/q${dto.question_index}/chunk-${dto.chunk_index}-${reservationId}.webm`;
    const minioPath = `s3://${BUCKET}/${objectName}`;

    await this.db.query(
      `INSERT INTO media_upload_reservations
       (id, session_id, media_type, question_index, chunk_index, minio_path, status)
       VALUES ($1,$2,$3,$4,$5,$6,'pending')`,
      [
        reservationId,
        sessionId,
        dto.media_type,
        dto.question_index,
        dto.chunk_index,
        minioPath,
      ],
    );

    const signed = await this.presignClient.presignedPutObject(
      BUCKET,
      objectName,
      EXPIRY,
    );

    return {
      reservation_id: reservationId,
      upload_url: signed,
      minio_path: minioPath,
      expires_in_seconds: EXPIRY,
    };
  }

  /** Verify chunk exists in MinIO and mark reservation uploaded. */
  async verifyChunk(userId: string, sessionId: string, dto: VerifyChunkDto) {
    await this.assertSessionWriteAccess(userId, sessionId);

    const res = await this.db.query(
      `SELECT * FROM media_upload_reservations
       WHERE id = $1 AND session_id = $2`,
      [dto.reservation_id, sessionId],
    );
    if (!res.rows[0]) throw new NotFoundException('Reservation not found');

    const row = res.rows[0];
    const path = String(row.minio_path);
    if (!path.startsWith(`s3://${BUCKET}/`)) {
      throw new BadRequestException('Invalid minio path');
    }
    const objectName = path.slice(`s3://${BUCKET}/`.length);

    try {
      const stat = await this.minio.statObject(BUCKET, objectName);
      await this.db.query(
        `UPDATE media_upload_reservations
         SET status = 'verified', byte_size = $1, verified_at = NOW()
         WHERE id = $2`,
        [stat.size ?? dto.byte_size, dto.reservation_id],
      );
      return { verified: true, byte_size: stat.size ?? dto.byte_size };
    } catch {
      await this.db.query(
        `UPDATE media_upload_reservations SET status = 'failed' WHERE id = $1`,
        [dto.reservation_id],
      );
      throw new BadRequestException('Chunk not found in storage');
    }
  }

  /** Finalize media manifest after interview ends. */
  async finalizeManifest(
    userId: string,
    sessionId: string,
    dto: FinalizeManifestDto,
  ) {
    await this.assertSessionWriteAccess(userId, sessionId);
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');

      // Serialize finalization for this session. This makes a browser retry a
      // new, explicit manifest revision rather than a racing duplicate write.
      const sessionRes = await client.query(
        `SELECT media_manifest_revision FROM interview_sessions
         WHERE id = $1 FOR UPDATE`,
        [sessionId],
      );
      if (!sessionRes.rows[0]) throw new NotFoundException('Session not found');
      const revision = (sessionRes.rows[0].media_manifest_revision ?? 0) + 1;

      const reservations = await client.query(
        `SELECT * FROM media_upload_reservations
         WHERE session_id = $1
         ORDER BY media_type, question_index, chunk_index, created_at`,
        [sessionId],
      );
      const verifiedRows = reservations.rows.filter(
        (row) => row.status === 'verified',
      );
      const pendingRows = reservations.rows.filter(
        (row) =>
          row.status === 'pending' &&
          (row.media_type === 'video' || row.media_type === 'screen'),
      );
      const hasCapture = verifiedRows.some(
        (row) => row.media_type === 'video' || row.media_type === 'screen',
      );
      if (!hasCapture) {
        throw new BadRequestException('No verified camera or screen media');
      }
      if (pendingRows.length > 0) {
        throw new BadRequestException(
          'Media uploads are still pending; retry finalization shortly',
        );
      }

      const manifest = {
        revision,
        chunks: verifiedRows.map((row) => ({
          reservation_id: row.id,
          media_type: row.media_type,
          question_index: row.question_index,
          chunk_index: row.chunk_index,
          minio_path: row.minio_path,
          byte_size: row.byte_size,
        })),
        summary: dto.summary,
        finalized_at: new Date().toISOString(),
      };

      await client.query(
        `INSERT INTO session_media_manifests (session_id, revision, manifest, is_complete, finalized_at)
         VALUES ($1, $2, $3, TRUE, NOW())`,
        [sessionId, revision, JSON.stringify(manifest)],
      );

      await client.query(
        `UPDATE interview_sessions
         SET media_manifest_revision = $1,
             status = CASE
               WHEN status IN (
                 'system_failed', 'forfeited', 'completed',
                 'evaluating', 'evaluation_failed', 'media_failed'
               ) THEN status
               ELSE 'awaiting_media'
             END
         WHERE id = $2`,
        [revision, sessionId],
      );

      // The interview itself is over once the complete recording is durable.
      // Report generation continues independently in the rich-media worker.
      await this.lifecycle.markCampaignCompleted(client, sessionId);

      // Ordering placeholders only: MediaRecorder timeslice is ~10s, but the
      // last chunk is usually shorter. rich-media-worker ffprobes each file
      // and rewrites start_ms/end_ms before chapter offsets / PiP seek map.
      for (const chunk of verifiedRows) {
        await client.query(
          `INSERT INTO interview_media
           (session_id, question_index, media_type, minio_path, start_ms, end_ms)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (session_id, minio_path) DO UPDATE SET
             question_index = EXCLUDED.question_index,
             media_type = EXCLUDED.media_type,
             start_ms = EXCLUDED.start_ms,
             end_ms = EXCLUDED.end_ms`,
          [
            sessionId,
            chunk.question_index,
            chunk.media_type,
            chunk.minio_path,
            chunk.chunk_index * 10_000,
            (chunk.chunk_index + 1) * 10_000,
          ],
        );
      }

      // The job ledger and outbox event share this transaction with the
      // manifest. Kafka can be unavailable or an event can be duplicated;
      // neither can make the recording disappear from post-processing.
      await client.query(
        `INSERT INTO rich_media_jobs
           (session_id, manifest_revision, status, attempt_count, next_attempt_at,
            lease_token, lease_expires_at, last_error, updated_at)
         VALUES ($1, $2, 'pending', 0, NOW(), NULL, NULL, NULL, NOW())
         ON CONFLICT (session_id) DO UPDATE SET
           manifest_revision = EXCLUDED.manifest_revision,
           status = 'pending',
           attempt_count = 0,
           next_attempt_at = NOW(),
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error = NULL,
           updated_at = NOW()`,
        [sessionId, revision],
      );

      await this.outbox.publishEvent(client, {
        aggregateType: 'session',
        aggregateId: sessionId,
        eventType: 'session.media_ready',
        topic: 'session.media_ready',
        payload: { sessionId, revision, timestamp: new Date().toISOString() },
      });

      await client.query('COMMIT');
      return {
        revision,
        chunk_count: verifiedRows.length,
        is_complete: true,
      };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async createSegment(
    userId: string,
    sessionId: string,
    dto: CreateSegmentDto,
  ) {
    await this.assertSessionWriteAccess(userId, sessionId);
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
    await this.assertSessionWriteAccess(userId, sessionId);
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

  async listForSession(userId: string, sessionId: string) {
    const session = await this.assertSessionAccess(userId, sessionId);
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
    const technicalReport = await this.db.query(
      `SELECT * FROM technical_reports WHERE session_id = $1`,
      [sessionId],
    );
    const integrityReport = await this.db
      .query(`SELECT * FROM integrity_reports WHERE session_id = $1`, [
        sessionId,
      ])
      .catch(() => ({ rows: [] as unknown[] }));

    // Fallback: If technical_report is missing, generate one on-the-fly from technical_media_events
    let effectiveTechnicalReport = technicalReport.rows[0] ?? null;
    if (!effectiveTechnicalReport && technicalEvents.rows.length > 0) {
      const tabSwitches = technicalEvents.rows.filter(
        (e) => e.event_type === 'tab_hidden',
      ).length;
      const fullscreenExits = technicalEvents.rows.filter(
        (e) => e.event_type === 'fullscreen_exit',
      ).length;
      const screenStops = technicalEvents.rows.filter(
        (e) => e.event_type === 'screen_share_stopped',
      ).length;
      effectiveTechnicalReport = {
        session_id: sessionId,
        tab_switch_count: tabSwitches,
        fullscreen_exit_count: fullscreenExits,
        screen_share_stop_count: screenStops,
        face_present_ratio: null,
        camera_coverage_ratio: null,
        observations: [
          ...(tabSwitches > 0
            ? [
                {
                  type: 'tab_switch',
                  count: tabSwitches,
                  source: 'browser_telemetry',
                },
              ]
            : []),
          ...(fullscreenExits > 0
            ? [
                {
                  type: 'fullscreen_exit',
                  count: fullscreenExits,
                  source: 'browser_telemetry',
                },
              ]
            : []),
          ...(screenStops > 0
            ? [
                {
                  type: 'screen_share_stop',
                  count: screenStops,
                  source: 'browser_telemetry',
                },
              ]
            : []),
        ],
        disclaimer:
          'Technical observations derived from raw browser telemetry.',
      };
    }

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
        `SELECT id, question_index, sentence_index, start_ms, end_ms, sentence_text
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
      const path = String(pip.minio_path ?? '');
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

    const chapterRows = chapters.rows as Array<{
      question_index: number;
      sentence_index: number;
      start_ms: number;
      end_ms: number;
      sentence_text: string;
    }>;

    return {
      media: mediaWithUrls,
      signals: signals.rows,
      interrupt_events: interrupts.rows,
      technical_events: technicalEvents.rows,
      technical_report: effectiveTechnicalReport,
      integrity_report: effectiveIntegrityReport,
      manifest: manifest.rows[0] ?? null,
      pip_media: pip ? { ...pip, playback_url: pip_playback_url } : null,
      pip_playback_url,
      chapters: chapterRows,
      sentence_transcript: chapterRows.map((c) => ({
        question_index: c.question_index,
        sentence_index: c.sentence_index,
        start_ms: c.start_ms,
        end_ms: c.end_ms,
        text: c.sentence_text,
      })),
      disclaimer:
        'Observable signals only — not a judgment of personality or confidence.',
    };
  }
}
