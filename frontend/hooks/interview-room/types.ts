export type RoomGate =
  | 'idle'
  | 'starting'
  | 'awaiting_fullscreen'
  | 'active'
  | 'paused'
  | 'forfeited'
  | 'completed'
  | 'system_failed';
