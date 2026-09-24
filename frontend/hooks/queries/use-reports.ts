'use client';

import { useQuery } from '@tanstack/react-query';
import { listReports } from '@/features/reports/api';

export const reportKeys = {
  all: ['reports'] as const,
};

export function useReportsQuery() {
  return useQuery({ queryKey: reportKeys.all, queryFn: listReports });
}
