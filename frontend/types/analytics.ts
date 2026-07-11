export interface AnalyticsMetrics {
  totalSessions: number;
  completedSessions: number;
  averageScore: number;
  averageDurationSeconds: number;
  timeSeries: Array<{
    period: string;
    sessions: number;
    completedSessions: number;
    averageScore: number;
  }>;
}
