/**
 * Signals that every answer of a session has its offline transcript decided
 * (stt.offline.ready), so the workflow can stop waiting for it.
 */
export interface OfflineReadyPublisher {
  publish(sessionId: string): Promise<void>;
}

export const OFFLINE_READY_PUBLISHER = Symbol('OFFLINE_READY_PUBLISHER');
