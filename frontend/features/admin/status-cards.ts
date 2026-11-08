import type { OpsStatus, ProbeState } from './types';

export type CardLevel = 'ok' | 'warn' | 'error' | 'unknown';

export interface StatusCard {
  key: string;
  level: CardLevel;
  /** i18n key of the card title. */
  titleKey: string;
  /** i18n key + params of the one-line summary. */
  summaryKey: string;
  summaryParams?: Record<string, string | number>;
  /** i18n key of the "what to do" hint (only when not ok). */
  hintKey?: string;
  href?: string;
}

/** Named thresholds (contract: named constants, tune here). */
export const KAFKA_LAG_WARN = 100;
export const KAFKA_LAG_ERROR = 1000;
export const OUTBOX_PENDING_WARN = 50;
export const OUTBOX_PENDING_ERROR = 500;
export const LIVE_CAPACITY_WARN_RATIO = 0.8;
export const MAIL_QUEUE_WAITING_WARN = 200;

function probeLevel(state: ProbeState | undefined): CardLevel {
  if (state === 'up') return 'ok';
  if (state === 'down') return 'error';
  return 'unknown';
}

function worst(levels: CardLevel[]): CardLevel {
  if (levels.includes('error')) return 'error';
  if (levels.includes('warn')) return 'warn';
  if (levels.length > 0 && levels.every((l) => l === 'unknown')) return 'unknown';
  return 'ok';
}

/**
 * Turn the raw ops snapshot into traffic-light cards with plain-language
 * hints. Pure, so the mapping is unit-tested independently of the page.
 */
export function buildStatusCards(status: OpsStatus): StatusCard[] {
  const cards: StatusCard[] = [];

  const infraNames = ['postgres', 'redis', 'kafka'];
  const infraDown = infraNames.filter((n) => status.dependencies[n]?.status === 'down');
  const infraLevel = status.errors.includes('dependencies')
    ? 'unknown'
    : worst(infraNames.map((n) => probeLevel(status.dependencies[n]?.status)));
  cards.push({
    key: 'infra',
    level: infraLevel,
    titleKey: 'admin.status.infra.title',
    summaryKey: infraDown.length ? 'admin.status.infra.down' : 'admin.status.infra.ok',
    summaryParams: { names: infraDown.join(', ') },
    hintKey: infraLevel === 'ok' ? undefined : 'admin.status.infra.hint',
  });

  const services: Array<[string, ProbeState | undefined]> = [
    ['aiService', status.workers.aiService?.status],
    ['workflowService', status.workers.workflowService?.status],
    ['mailWorker', status.workers.mailWorker?.status],
  ];
  const servicesDown = services.filter(([, s]) => s === 'down').map(([n]) => n);
  const servicesLevel = worst(services.map(([, s]) => probeLevel(s)));
  cards.push({
    key: 'services',
    level: servicesLevel,
    titleKey: 'admin.status.services.title',
    summaryKey: servicesDown.length ? 'admin.status.services.down' : 'admin.status.services.ok',
    summaryParams: { count: servicesDown.length },
    hintKey: servicesLevel === 'ok' ? undefined : 'admin.status.services.hint',
  });

  // Background workers report through worker_heartbeats (stale > 60 s = down).
  const bgWorkers: Array<[string, ProbeState | undefined]> = [
    ['richMediaWorker', status.workers.richMediaWorker?.status],
    ['integrityWorker', status.workers.integrityWorker?.status],
  ];
  const bgDown = bgWorkers.filter(([, s]) => s === 'down').map(([n]) => n);
  const bgLevel = worst(bgWorkers.map(([, s]) => probeLevel(s)));
  cards.push({
    key: 'workers',
    level: bgLevel,
    titleKey: 'admin.status.workers.title',
    summaryKey:
      bgLevel === 'unknown'
        ? 'admin.status.workers.unknown'
        : bgDown.length
          ? 'admin.status.workers.down'
          : 'admin.status.workers.ok',
    summaryParams: { count: bgDown.length },
    hintKey: bgLevel === 'ok' || bgLevel === 'unknown' ? undefined : 'admin.status.workers.hint',
  });

  const maxLag = status.kafka.groups.reduce((max, g) => Math.max(max, g.totalLag), 0);
  const laggiest = status.kafka.groups.find((g) => g.totalLag === maxLag);
  const kafkaLevel: CardLevel = !status.kafka.available
    ? 'unknown'
    : maxLag >= KAFKA_LAG_ERROR
      ? 'error'
      : maxLag >= KAFKA_LAG_WARN
        ? 'warn'
        : 'ok';
  cards.push({
    key: 'kafka',
    level: kafkaLevel,
    titleKey: 'admin.status.kafka.title',
    summaryKey: status.kafka.available ? 'admin.status.kafka.lag' : 'admin.status.unknown',
    summaryParams: { lag: maxLag, group: laggiest?.groupId ?? '-' },
    hintKey:
      kafkaLevel === 'warn' || kafkaLevel === 'error' ? 'admin.status.kafka.hint' : undefined,
  });

  const dlqOpen = status.deadLetters.open;
  const dlqLevel: CardLevel = status.errors.includes('deadLetters')
    ? 'unknown'
    : dlqOpen > 0
      ? 'warn'
      : 'ok';
  cards.push({
    key: 'deadLetters',
    level: dlqLevel,
    titleKey: 'admin.status.dlq.title',
    summaryKey: 'admin.status.dlq.open',
    summaryParams: { count: dlqOpen },
    hintKey: dlqLevel === 'warn' ? 'admin.status.dlq.hint' : undefined,
    href: '/admin/incidents/dead-letters',
  });

  const outboxLevel: CardLevel = status.errors.includes('outbox')
    ? 'unknown'
    : status.outbox.failed > 0 || status.outbox.pending >= OUTBOX_PENDING_ERROR
      ? 'error'
      : status.outbox.pending >= OUTBOX_PENDING_WARN
        ? 'warn'
        : 'ok';
  cards.push({
    key: 'outbox',
    level: outboxLevel,
    titleKey: 'admin.status.outbox.title',
    summaryKey: 'admin.status.outbox.summary',
    summaryParams: { pending: status.outbox.pending, failed: status.outbox.failed },
    hintKey: outboxLevel === 'ok' || outboxLevel === 'unknown' ? undefined : 'admin.status.outbox.hint',
    href: outboxLevel === 'warn' || outboxLevel === 'error' ? '/admin/incidents/outbox' : undefined,
  });

  const { active, capacity } = status.liveSessions;
  const liveLevel: CardLevel =
    capacity > 0 && active >= capacity
      ? 'error'
      : capacity > 0 && active >= capacity * LIVE_CAPACITY_WARN_RATIO
        ? 'warn'
        : 'ok';
  cards.push({
    key: 'live',
    level: status.errors.includes('liveSessions') ? 'unknown' : liveLevel,
    titleKey: 'admin.status.live.title',
    summaryKey: capacity > 0 ? 'admin.status.live.capacity' : 'admin.status.live.unlimited',
    summaryParams: { active, capacity },
    hintKey: liveLevel === 'ok' ? undefined : 'admin.status.live.hint',
  });

  const rmFailed = status.richMedia.failed ?? 0;
  const rmRetry = status.richMedia.retry_wait ?? 0;
  const { integrityMissing, evaluationFailed, evaluating } = status.pipeline24h;
  const pipelineLevel: CardLevel =
    status.errors.includes('richMedia') || status.errors.includes('pipeline24h')
      ? 'unknown'
      : rmFailed > 0 || evaluationFailed > 0
        ? 'error'
        : integrityMissing > 0 || rmRetry > 0
          ? 'warn'
          : 'ok';
  cards.push({
    key: 'pipeline',
    level: pipelineLevel,
    titleKey: 'admin.status.pipeline.title',
    summaryKey: 'admin.status.pipeline.summary',
    summaryParams: {
      richMediaFailed: rmFailed,
      integrityMissing,
      evaluationFailed,
      evaluating,
    },
    hintKey:
      pipelineLevel === 'warn' || pipelineLevel === 'error'
        ? 'admin.status.pipeline.hint'
        : undefined,
    href: '/admin/monitor/sessions',
  });

  const mail = status.mail;
  const waiting = mail?.queue?.waiting ?? 0;
  const mailLevel: CardLevel = !mail
    ? 'unknown'
    : mail.workerOnline === false
      ? 'error'
      : (mail.queue?.failed ?? 0) > 0 || waiting >= MAIL_QUEUE_WAITING_WARN
        ? 'warn'
        : 'ok';
  cards.push({
    key: 'mail',
    level: mailLevel,
    titleKey: 'admin.status.mail.title',
    summaryKey: mail ? 'admin.status.mail.summary' : 'admin.status.unknown',
    summaryParams: { waiting, failed: mail?.queue?.failed ?? 0 },
    hintKey:
      mailLevel === 'error'
        ? 'admin.status.mail.hintOffline'
        : mailLevel === 'warn'
          ? 'admin.status.mail.hint'
          : undefined,
    href: '/admin/monitor/mail',
  });

  return cards;
}
