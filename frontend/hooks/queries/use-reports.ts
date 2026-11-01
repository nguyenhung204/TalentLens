'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getReportDecision, listReports, setReportDecision } from '@/features/reports/api';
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
      // The queue shows the decision too.
      void queryClient.invalidateQueries({ queryKey: reportKeys.all, exact: true });
    },
  });
}
