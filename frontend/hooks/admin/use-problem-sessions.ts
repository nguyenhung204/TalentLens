'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { listProblemSessions } from '@/features/admin/api';
import type { ProblemSessionQuery } from '@/features/admin/types';

/** Server-paged "sessions with problems" (keeps the previous page while the next loads). */
export function useProblemSessions(query: ProblemSessionQuery) {
  return useQuery({
    queryKey: ['admin', 'problem-sessions', query.status ?? '', query.page, query.pageSize],
    queryFn: () => listProblemSessions(query),
    placeholderData: keepPreviousData,
  });
}
