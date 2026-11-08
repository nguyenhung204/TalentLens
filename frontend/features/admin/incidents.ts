import {
  KAFKA_LAG_ERROR,
  KAFKA_LAG_WARN,
  LIVE_CAPACITY_WARN_RATIO,
  MAIL_QUEUE_WAITING_WARN,
  OUTBOX_PENDING_ERROR,
  OUTBOX_PENDING_WARN,
} from './status-cards';
import type { OpsStatus } from './types';

export type IncidentLevel = 'error' | 'warn';

/** One "current incident" line on the overview, linking to where it is handled. */
export interface Incident {
  key: string;
  level: IncidentLevel;
  /** i18n key + params of the one-line description. */
  messageKey: string;
  params?: Record<string, string | number>;
  href: string;
}

const INFRA = '/admin/monitor/infrastructure';
const PIPELINE = '/admin/monitor/pipeline';
const MAIL = '/admin/monitor/mail';
const SESSIONS = '/admin/monitor/sessions';

/** Status sections read from PostgreSQL (reported in `errors` when the DB fails). */
const DB_SECTIONS = ['outbox', 'deadLetters', 'richMedia', 'pipeline24h', 'liveSessions', 'workerHeartbeats'];

/**
 * Pure: ops snapshot → incidents, errors first. Each item says what is wrong
 * in one line and links to the page that explains or fixes it.
 */
export function buildIncidents(status: OpsStatus): Incident[] {
  const out: Incident[] = [];
  const add = (incident: Incident) => out.push(incident);
  const deps = status.dependencies ?? {};

  for (const [name, dep] of Object.entries(deps)) {
    if (dep?.status !== 'down') continue;
    add(
      name === 'postgres'
        ? { key: 'dep-postgres', level: 'error', messageKey: 'adminConsole.incident.postgres', href: INFRA }
        : {
            key: `dep-${name}`,
            level: 'error',
            messageKey: 'adminConsole.incident.dependencyDown',
            params: { name },
            href: INFRA,
          },
    );
  }
  if (status.errors.includes('dependencies')) {
    add({ key: 'dep-unknown', level: 'warn', messageKey: 'adminConsole.incident.probeFailed', href: INFRA });
  }
  // A DB outage already explains every failed DB section; list them only otherwise.
  if (deps.postgres?.status !== 'down') {
    for (const section of DB_SECTIONS.filter((s) => status.errors.includes(s))) {
      add({
        key: `section-${section}`,
        level: 'warn',
        messageKey: 'adminConsole.incident.sectionFailed',
        params: { section },
        href: INFRA,
      });
    }
  }

  for (const [key, worker] of Object.entries(status.workers ?? {})) {
    if (worker?.status !== 'down' || key === 'aiService' || key === 'workflowService') continue;
    add({
      key: `worker-${key}`,
      level: 'error',
      messageKey: 'adminConsole.incident.workerDown',
      params: { name: key },
      href: key === 'mailWorker' ? MAIL : INFRA,
    });
  }

  const maxLag = status.kafka.groups.reduce((max, g) => Math.max(max, g.totalLag), 0);
  if (status.kafka.available && maxLag >= KAFKA_LAG_WARN) {
    add({
      key: 'kafka-lag',
      level: maxLag >= KAFKA_LAG_ERROR ? 'error' : 'warn',
      messageKey: 'adminConsole.incident.kafkaLag',
      params: { lag: maxLag },
      href: PIPELINE,
    });
  }

  if (!status.errors.includes('outbox')) {
    const { failed, pending } = status.outbox;
    if (failed > 0) {
      add({ key: 'outbox-failed', level: 'error', messageKey: 'adminConsole.incident.outboxFailed', params: { count: failed }, href: '/admin/incidents/outbox' });
    }
    if (pending >= OUTBOX_PENDING_WARN) {
      add({
        key: 'outbox-pending',
        level: pending >= OUTBOX_PENDING_ERROR ? 'error' : 'warn',
        messageKey: 'adminConsole.incident.outboxPending',
        params: { count: pending },
        href: PIPELINE,
      });
    }
  }

  if (!status.errors.includes('deadLetters') && status.deadLetters.open > 0) {
    add({ key: 'dlq-open', level: 'warn', messageKey: 'adminConsole.incident.dlqOpen', params: { count: status.deadLetters.open }, href: '/admin/incidents/dead-letters' });
  }

  const { active, capacity } = status.liveSessions;
  if (!status.errors.includes('liveSessions') && capacity > 0 && active >= capacity * LIVE_CAPACITY_WARN_RATIO) {
    add({
      key: 'live-capacity',
      level: active >= capacity ? 'error' : 'warn',
      messageKey: 'adminConsole.incident.capacity',
      params: { active, capacity },
      href: INFRA,
    });
  }

  const rmFailed = status.richMedia.failed ?? 0;
  const { evaluationFailed, integrityMissing } = status.pipeline24h;
  if (rmFailed > 0) {
    add({ key: 'rich-media', level: 'error', messageKey: 'adminConsole.incident.richMediaFailed', params: { count: rmFailed }, href: SESSIONS });
  }
  if (evaluationFailed > 0) {
    add({ key: 'evaluation', level: 'error', messageKey: 'adminConsole.incident.evaluationFailed', params: { count: evaluationFailed }, href: SESSIONS });
  }
  if (integrityMissing > 0) {
    add({ key: 'integrity', level: 'warn', messageKey: 'adminConsole.incident.integrityMissing', params: { count: integrityMissing }, href: SESSIONS });
  }

  const mailQueue = status.mail?.queue;
  const waiting = mailQueue?.waiting ?? 0;
  const mailFailed = mailQueue?.failed ?? 0;
  if (mailFailed > 0 || waiting >= MAIL_QUEUE_WAITING_WARN) {
    add({ key: 'mail-queue', level: 'warn', messageKey: 'adminConsole.incident.mailQueue', params: { waiting, failed: mailFailed }, href: MAIL });
  }

  // Stable: errors first, otherwise keep insertion (severity-of-layer) order.
  return [...out.filter((i) => i.level === 'error'), ...out.filter((i) => i.level === 'warn')];
}
