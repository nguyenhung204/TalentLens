/** Injection token for the BullMQ Queue instance */
export const BULLMQ_QUEUE = 'BULLMQ_QUEUE';

/** Injection token for the BullMQ Dead-Letter Queue instance */
export const BULLMQ_DLQ = 'BULLMQ_DLQ';

/** Injection token for BullMQ module configuration */
export const BULLMQ_CONFIG = 'BULLMQ_CONFIG';

/** Default queue name */
export const DEFAULT_QUEUE_NAME = 'default';

/** Default dead-letter queue suffix */
export const DEFAULT_DLQ_SUFFIX = 'dead-letter';

/** Default worker concurrency */
export const DEFAULT_CONCURRENCY = 5;

/** Default maximum retry attempts */
export const DEFAULT_MAX_RETRIES = 5;

/** Default base backoff delay in milliseconds */
export const DEFAULT_BASE_BACKOFF_DELAY = 1000;
