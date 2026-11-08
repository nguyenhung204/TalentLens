import { Injectable, Logger } from '@nestjs/common';
import {
  DeadLetterRepository,
  LiveSessionRepository,
  OpsStatusRepository,
  OutboxEventRepository,
  TransactionManager,
} from '../database';
import type { WorkerHeartbeatRow } from '../database/repositories/ops-status.repository';
import { DependencyCheckerService } from '../health/dependency-checker.service';
import { MailQueueAdminService } from '../mail/mail-queue-admin.service';
import {
  LiveSessionAdmission,
  countLiveSessions,
} from '../interviews/live-session-admission';
import { KafkaLagService, KafkaLagSnapshot } from './kafka-lag.service';
import { INTEGRITY_GRACE_MINUTES } from './session-ops.service';

export type ProbeState = 'up' | 'down' | 'unknown';

/** A worker whose heartbeat row is older than this is shown as down. */
export const WORKER_HEARTBEAT_STALE_SECONDS = 60;
/** worker_heartbeats.worker_name (migration 46) → status key. */
export const HEARTBEAT_WORKERS: Readonly<Record<string, string>> = {
  richMediaWorker: 'rich-media-worker',
  integrityWorker: 'integrity-worker',
};

export type { WorkerHeartbeatRow };

/** up = fresh row, down = stale ("mất kết nối"), unknown = never reported. */
export function heartbeatState(row: WorkerHeartbeatRow | undefined): {
  status: ProbeState;
  detail?: string;
  lastSeenAt?: string;
} {
  if (!row) return { status: 'unknown', detail: 'no_heartbeat' };
  const lastSeenAt = new Date(row.last_seen_at).toISOString();
  const age = Number(row.age_seconds);
  if (!Number.isFinite(age) || age > WORKER_HEARTBEAT_STALE_SECONDS) {
    return { status: 'down', detail: 'heartbeat_stale', lastSeenAt };
  }
  return { status: 'up', lastSeenAt };
}

export interface OpsStatus {
  collectedAt: string;
  dependencies: Record<
    string,
    { status: ProbeState; error?: string; latencyMs: number }
  >;
  workers: Record<
    string,
    { status: ProbeState; detail?: string; lastSeenAt?: string }
  >;
  kafka: KafkaLagSnapshot;
  /** capacity 0 = LIVE_SESSION_CAPACITY not configured (no limit). */
  liveSessions: { active: number; capacity: number; mode: string };
  richMedia: Record<string, number>;
  outbox: { pending: number; failed: number; oldestPendingAt: string | null };
  deadLetters: {
    open: number;
    byTopic: Array<{ topic: string; count: number }>;
  };
  mail: Record<string, unknown> | null;
  pipeline24h: {
    evaluating: number;
    evaluationFailed: number;
    integrityMissing: number;
  };
  errors: string[];
}

/**
 * One read-only snapshot for "Tổng quan hệ thống". Every section is
 * collected independently: a failing probe marks its own section unknown and
 * is listed in `errors`, it never fails the whole page.
 */
@Injectable()
export class OpsStatusService {
  private readonly logger = new Logger(OpsStatusService.name);
  private readonly admission: LiveSessionAdmission;

  constructor(
    private readonly opsRepo: OpsStatusRepository,
    private readonly outboxEvents: OutboxEventRepository,
    private readonly deadLetterRepo: DeadLetterRepository,
    private readonly liveSessionRepo: LiveSessionRepository,
    tx: TransactionManager,
    private readonly deps: DependencyCheckerService,
    private readonly kafkaLag: KafkaLagService,
    private readonly mailQueue: MailQueueAdminService,
  ) {
    this.admission = new LiveSessionAdmission(tx, liveSessionRepo);
  }

  async status(): Promise<OpsStatus> {
    const errors: string[] = [];
    const safe = async <T>(
      label: string,
      fallback: T,
      work: () => Promise<T>,
    ): Promise<T> => {
      try {
        return await work();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`ops status ${label} failed: ${message}`);
        errors.push(label);
        return fallback;
      }
    };

    const [
      dependencies,
      kafka,
      live,
      richMedia,
      outbox,
      deadLetters,
      mail,
      pipeline,
      heartbeats,
    ] = await Promise.all([
      safe('dependencies', {} as OpsStatus['dependencies'], () =>
        this.deps.check(),
      ),
      this.kafkaLag.snapshot(),
      safe(
        'liveSessions',
        {
          active: 0,
          capacity: this.admission.capacity,
          mode: this.admission.mode,
        },
        () => this.liveSessions(),
      ),
      safe('richMedia', {} as Record<string, number>, () => this.richMedia()),
      safe('outbox', { pending: 0, failed: 0, oldestPendingAt: null }, () =>
        this.outbox(),
      ),
      safe('deadLetters', { open: 0, byTopic: [] }, () => this.deadLetters()),
      safe<Record<string, unknown> | null>('mail', null, () =>
        this.mailQueue.monitor(),
      ),
      safe(
        'pipeline24h',
        { evaluating: 0, evaluationFailed: 0, integrityMissing: 0 },
        () => this.pipeline(),
      ),
      safe<Map<string, WorkerHeartbeatRow> | null>(
        'workerHeartbeats',
        null,
        () => this.workerHeartbeats(),
      ),
    ]);

    const depState = (name: string): ProbeState =>
      (dependencies as Record<string, { status: ProbeState }>)[name]?.status ??
      'unknown';
    const workers: OpsStatus['workers'] = {
      aiService: { status: depState('ai') },
      workflowService: { status: depState('temporal') },
      mailWorker: {
        status: mail ? (mail.workerOnline ? 'up' : 'down') : 'unknown',
      },
    };
    for (const [key, workerName] of Object.entries(HEARTBEAT_WORKERS)) {
      workers[key] = heartbeats
        ? heartbeatState(heartbeats.get(workerName))
        : { status: 'unknown', detail: 'heartbeat_unavailable' };
    }

    return {
      collectedAt: new Date().toISOString(),
      dependencies,
      workers,
      kafka,
      liveSessions: live,
      richMedia,
      outbox,
      deadLetters,
      mail,
      pipeline24h: pipeline,
      errors,
    };
  }

  private async liveSessions(): Promise<OpsStatus['liveSessions']> {
    // Same predicate as admission (age cap included): abandoned rows past
    // LIVE_SESSION_MAX_AGE_MIN do not hold a seat, so they are not "live".
    return {
      active: await countLiveSessions(
        this.liveSessionRepo,
        this.admission.maxAgeMinutes,
      ),
      capacity: this.admission.capacity,
      mode: this.admission.mode,
    };
  }

  private async workerHeartbeats(): Promise<Map<string, WorkerHeartbeatRow>> {
    // Age is computed by PostgreSQL so gateway/DB clock skew cannot fake it.
    const rows = await this.opsRepo.findWorkerHeartbeats(
      Object.values(HEARTBEAT_WORKERS),
    );
    return new Map(rows.map((row) => [row.worker_name, row]));
  }

  private async richMedia(): Promise<Record<string, number>> {
    const rows = await this.opsRepo.countRichMediaJobsByStatus();
    const out: Record<string, number> = {
      pending: 0,
      processing: 0,
      retry_wait: 0,
      ready: 0,
      failed: 0,
    };
    for (const row of rows) out[row.status] = Number(row.count);
    return out;
  }

  private async outbox(): Promise<OpsStatus['outbox']> {
    const row = await this.outboxEvents.backlog();
    return {
      pending: Number(row?.pending ?? 0),
      failed: Number(row?.failed ?? 0),
      oldestPendingAt: row?.oldest ? new Date(row.oldest).toISOString() : null,
    };
  }

  private async deadLetters(): Promise<OpsStatus['deadLetters']> {
    const rows = await this.deadLetterRepo.countOpenByTopic();
    const byTopic = rows.map((r) => ({
      topic: r.topic,
      count: Number(r.count),
    }));
    return { open: byTopic.reduce((sum, t) => sum + t.count, 0), byTopic };
  }

  private async pipeline(): Promise<OpsStatus['pipeline24h']> {
    const row = await this.opsRepo.pipelineCounts24h(INTEGRITY_GRACE_MINUTES);
    return {
      evaluating: Number(row?.evaluating ?? 0),
      evaluationFailed: Number(row?.evaluation_failed ?? 0),
      integrityMissing: Number(row?.integrity_missing ?? 0),
    };
  }
}
