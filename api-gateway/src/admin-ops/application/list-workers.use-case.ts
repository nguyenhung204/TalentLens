import { Injectable, Logger } from '@nestjs/common';
import { OpsStatusRepository } from '../../database';
import type { WorkerHeartbeatDetailRow } from '../../database/repositories/ops-status.repository';
import {
  DependencyCheckerService,
  type DependencyName,
} from '../../health/dependency-checker.service';
import { WORKER_HEARTBEAT_STALE_SECONDS } from '../ops-status.service';
import { redactPii } from '../pii-redaction';

export type WorkerKind = 'heartbeat' | 'mail' | 'probe';
export type WorkerStatus = 'up' | 'down' | 'unknown';

export interface WorkerView {
  name: string;
  kind: WorkerKind;
  host: string | null;
  lastSeenAt: string | null;
  ageSeconds: number | null;
  status: WorkerStatus;
  meta: unknown;
}

/** Services without a heartbeat row; their gRPC readiness stands in. */
const PROBED_SERVICES: ReadonlyArray<[string, DependencyName]> = [
  ['ai-service', 'ai'],
  ['workflow-service', 'temporal'],
];

function fromHeartbeat(
  row: WorkerHeartbeatDetailRow,
  kind: WorkerKind,
): WorkerView {
  const age = Number(row.age_seconds);
  const known = Number.isFinite(age);
  return {
    name: row.worker_name,
    kind,
    host: row.host,
    lastSeenAt: new Date(row.last_seen_at).toISOString(),
    ageSeconds: known ? Math.max(0, Math.round(age)) : null,
    status: known && age <= WORKER_HEARTBEAT_STALE_SECONDS ? 'up' : 'down',
    meta: redactPii(row.meta ?? {}),
  };
}

/**
 * `GET /admin/ops/workers`: every background worker heartbeat (age computed
 * by PostgreSQL, stale after 60 s) plus the probed services. A failing
 * source is skipped rather than failing the whole list.
 */
@Injectable()
export class ListWorkersUseCase {
  private readonly logger = new Logger(ListWorkersUseCase.name);

  constructor(
    private readonly opsRepo: OpsStatusRepository,
    private readonly deps: DependencyCheckerService,
  ) {}

  async execute(): Promise<{ items: WorkerView[] }> {
    const [heartbeats, mail, probes] = await Promise.all([
      this.safe(() => this.opsRepo.listAllWorkerHeartbeats()),
      this.safe(() => this.opsRepo.listMailWorkerHeartbeats()),
      Promise.all(PROBED_SERVICES.map(([, dep]) => this.deps.checkOne(dep))),
    ]);
    const items: WorkerView[] = [
      ...(heartbeats ?? []).map((r) => fromHeartbeat(r, 'heartbeat')),
      ...(mail ?? []).map((r) => fromHeartbeat(r, 'mail')),
      ...PROBED_SERVICES.map(([name], i) => ({
        name,
        kind: 'probe' as const,
        host: null,
        lastSeenAt: null,
        ageSeconds: null,
        status: probes[i].status,
        meta: { latencyMs: probes[i].latencyMs },
      })),
    ];
    return { items };
  }

  private async safe<T>(work: () => Promise<T>): Promise<T | null> {
    try {
      return await work();
    } catch (error) {
      this.logger.warn(
        `workers list source failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }
}
