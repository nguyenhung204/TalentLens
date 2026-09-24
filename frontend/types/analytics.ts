export interface AnalyticsMetrics {
  totalSessions: number;
  completedSessions: number;
  averageScore: number;
  /** Matches the workflow gRPC response: seconds, not a frontend alias. */
  averageDuration: number;
}
