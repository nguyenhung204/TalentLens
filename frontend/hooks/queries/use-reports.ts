'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getReportDecision, getReportSessionStatus, listReports, setReportDecision } from '@/features/reports/api';
import { hrKeys } from '@/features/hr-views/queries';
import type { HrDecisionValue } from '@/features/reports/types';

export const reportKeys = {
  all: ['reports'] as const,
  decision: (sessionId: string) => ['reports', 'decision', sessionId] as const,
};

export function useReportsQuery() {
  return useQuery({ queryKey: reportKeys.all, queryFn: listReports });
}

export function useReportDecisionQuery(sessionId: string | undefined) {
  return useQuery({
    queryKey: reportKeys.decision(sessionId ?? ''),
    queryFn: () => getReportDecision(sessionId as string),
    enabled: !!sessionId,
  });
}

export function useSetReportDecision(sessionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { decision: HrDecisionValue; note?: string }) =>
      setReportDecision(sessionId, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: reportKeys.decision(sessionId) });
      // The queue and the HR lists show the decision too.
      void queryClient.invalidateQueries({ queryKey: reportKeys.all, exact: true });
      void queryClient.invalidateQueries({ queryKey: hrKeys.all });
    },
  });
}

/** Polled while a report is not listed yet, so the page flips to the report when it is ready. */
export function useReportSessionStatusQuery(sessionId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['reports', 'session-status', sessionId ?? ''] as const,
    queryFn: () => getReportSessionStatus(sessionId as string),
    enabled: !!sessionId && enabled,
    refetchInterval: 8000,
  });
}
