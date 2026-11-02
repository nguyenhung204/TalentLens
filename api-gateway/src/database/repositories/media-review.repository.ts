import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';

type Row = Record<string, any>;

/**
 * Read model + telemetry writes for session media review: observable signals,
 * interrupts, technical events, integrity report, manifests, chapters, PiP.
 * Reads of tables that may not be migrated yet resolve to an empty result.
 */
@Injectable()
export class MediaReviewRepository extends BaseRepository {
  /** Signals written for the session in the last 10 seconds (spam guard). */
  async countSignalsInLast10Seconds(sessionId: string): Promise<number> {
    const row = await this.queryOne<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM observable_signals
       WHERE session_id = $1 AND created_at > NOW() - INTERVAL '10 seconds'`,
      [sessionId],
    );
    return row?.n ?? 0;
  }

  async insertSignal(input: {
    sessionId: string;
    questionIndex: number;
    signalType: string;
    valueJson: string;
  }): Promise<Row> {
    const result = await this.query(
      `INSERT INTO observable_signals
       (session_id, question_index, signal_type, value_json)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [input.sessionId, input.questionIndex, input.signalType, input.valueJson],
    );
    return result.rows[0];
  }

  async listSignals(sessionId: string): Promise<Row[]> {
    const result = await this.query(
      `SELECT * FROM observable_signals WHERE session_id = $1 ORDER BY question_index, created_at`,
      [sessionId],
    );
    return result.rows;
  }

  async listInterruptEvents(sessionId: string): Promise<Row[]> {
    const result = await this.query(
      `SELECT * FROM session_interrupt_events WHERE session_id = $1 ORDER BY created_at`,
      [sessionId],
    );
    return result.rows;
  }

  async listTechnicalEvents(sessionId: string): Promise<Row[]> {
    const result = await this.query(
      `SELECT * FROM technical_media_events WHERE session_id = $1 ORDER BY created_at`,
      [sessionId],
    );
    return result.rows;
  }

  async findIntegrityReport(sessionId: string): Promise<Row | null> {
    return this.queryOne(
      `SELECT * FROM integrity_reports WHERE session_id = $1`,
      [sessionId],
    ).catch(() => null);
  }

  async findLatestManifest(sessionId: string): Promise<Row | null> {
    return this.queryOne(
      `SELECT * FROM session_media_manifests WHERE session_id = $1 ORDER BY revision DESC LIMIT 1`,
      [sessionId],
    );
  }

  async listSentenceChapters(sessionId: string): Promise<Row[]> {
    try {
      const result = await this.query(
        `SELECT id, question_index, sentence_index, start_ms, end_ms, sentence_text, speaker
         FROM interview_sentence_chapters
         WHERE session_id = $1
         ORDER BY start_ms ASC, question_index ASC, sentence_index ASC`,
        [sessionId],
      );
      return result.rows;
    } catch {
      return [];
    }
  }

  async findPipMedia(sessionId: string): Promise<Row | null> {
    return this.queryOne(
      `SELECT id, minio_path, duration_ms, status, error_message, created_at, updated_at
         FROM interview_pip_media WHERE session_id = $1`,
      [sessionId],
    ).catch(() => null);
  }

  /** Reconciliation job state for the session's rich media. */
  async findRichMediaJob(sessionId: string): Promise<Row | null> {
    return this.queryOne(
      `SELECT status, last_error FROM rich_media_jobs WHERE session_id = $1`,
      [sessionId],
    ).catch(() => null);
  }
}
