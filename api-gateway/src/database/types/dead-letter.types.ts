export type DeadLetterStatus = 'open' | 'replayed' | 'discarded' | 'all';
export type DeadLetterResolution = 'replayed' | 'discarded';

export interface DeadLetterRow {
  id: string;
  source: string;
  event_id: string;
  topic: string;
  aggregate_type: string | null;
  aggregate_id: string | null;
  event_type: string | null;
  payload: unknown;
  error_message: string;
  retry_count: number;
  failed_at: Date | string;
  resolved_at: Date | string | null;
  resolution: DeadLetterResolution | null;
  resolved_by: string | null;
  resolution_note: string | null;
  replay_count: number;
  last_replayed_at: Date | string | null;
  origin_service: string | null;
  original_event_id: string | null;
  message_key: string | null;
  headers: Record<string, string> | null;
}
