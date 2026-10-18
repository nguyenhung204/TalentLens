export interface AnalyticsMetrics {
  totalSessions: number;
  completedSessions: number;
  /** null when the period has no completed (scored) session. */
  averageScore: number | null;
  /** Seconds, matching the workflow gRPC response; null when there is no data. */
  averageDuration: number | null;
}
