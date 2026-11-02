export interface OutboxEvent {
  id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  topic: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'processed' | 'failed';
  created_at: Date;
  processed_at: Date | null;
  retry_count: number;
  error_message: string | null;
  next_attempt_at: Date;
}

export interface PublishEventParams {
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  topic: string;
  payload: Record<string, unknown>;
}
