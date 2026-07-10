/**
 * Payload for triggering an email notification workflow.
 */
export interface EmailNotificationPayload {
  to: string;
  subject: string;
  body: string;
  templateId?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Payload for triggering an audit log workflow.
 */
export interface AuditLogPayload {
  action: string;
  userId: string;
  resource: string;
  resourceId?: string;
  details?: Record<string, unknown>;
  timestamp?: string;
}

/**
 * Represents a queued task waiting to be sent to Temporal
 * when the server becomes available again.
 */
export interface QueuedTask {
  workflowName: string;
  workflowId: string;
  payload: Record<string, unknown>;
  queuedAt: number;
  retryCount: number;
}
