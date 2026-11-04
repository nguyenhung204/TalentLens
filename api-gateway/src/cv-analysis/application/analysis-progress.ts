import type {
  CvAnalysisProgressEmitter,
  CvAnalysisProgressPayload,
} from './ports';

/** Minimal logger surface the helper needs (Nest `Logger` satisfies it). */
export interface ProgressLogger {
  warn(message: string): void;
}

/**
 * Best-effort websocket progress: a broken socket must never fail the HTTP
 * request that already committed its outbox row, so emit errors are logged
 * and swallowed. Always call this AFTER the transaction has committed.
 */
export function emitCvAnalysisProgress(
  gateway: CvAnalysisProgressEmitter,
  logger: ProgressLogger,
  payload: CvAnalysisProgressPayload,
): void {
  try {
    gateway.emitCvAnalysisProgress(payload);
  } catch (error) {
    logger.warn(`Failed to emit CV analysis progress: ${error}`);
  }
}

/** Builds the `failed` payload emitted when a trigger could not be queued. */
export function failedProgress(
  fileId: string,
  userId: string,
  prefix: string,
  error: unknown,
): CvAnalysisProgressPayload {
  return {
    fileId,
    userId,
    status: 'failed',
    progress: 0,
    message: `${prefix}: ${error instanceof Error ? error.message : String(error)}`,
  };
}
