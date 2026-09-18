/**
 * Priority levels for BullMQ jobs.
 * Lower number = higher priority.
 */
export enum JobPriority {
  HIGH = 1,
  MEDIUM = 2,
  LOW = 3,
}

/**
 * Generic interface for defining job types that can be processed by BullMQ.
 */
export interface JobDefinition<T = unknown> {
  /** Unique name identifying the job type */
  name: string;
  /** Job payload data */
  data: T;
  /** Priority level (default: MEDIUM) */
  priority?: JobPriority;
}

/**
 * Options for enqueuing a job.
 */
export interface EnqueueOptions {
  /** Priority level override (default: MEDIUM) */
  priority?: JobPriority;
  /** Delay in milliseconds before the job becomes available */
  delay?: number;
  /** Custom job ID (for deduplication) */
  jobId?: string;
}

/**
 * Configuration for the BullMQ module.
 */
export interface BullMQModuleConfig {
  /** Redis connection URL (default: redis://redis:6379) */
  redisUrl: string;
  /** Worker concurrency (default: 5) */
  concurrency: number;
  /** Maximum retry attempts (default: 5) */
  maxRetries: number;
  /** Base delay for exponential backoff in ms (default: 1000) */
  baseBackoffDelay: number;
  rateLimit?: { max: number; duration: number };
  /** Queue name (default: 'default') */
  queueName: string;
  /** Dead-letter queue name suffix (default: 'dead-letter') */
  dlqSuffix: string;
}

/**
 * Interface for job handlers (workers).
 * Implement this to process specific job types.
 */
export interface JobHandler<T = unknown> {
  /** The job name this handler processes */
  readonly jobName: string;
  /** Process the job data */
  handle(data: T): Promise<void>;
}
