'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getOutboxEvent, listOutbox, retryOutboxEvent, type OutboxListStatus } from '@/features/admin/outbox-api';
import { OPS_STATUS_KEY } from './use-ops-status';

export const OUTBOX_KEY = ['admin', 'outbox'] as const;

/** Server-paged outbox rows of one status (keeps the previous page while loading). */
export function useOutboxList(query: { status: OutboxListStatus; topic?: string; page: number; pageSize: number }) {
  return useQuery({
    queryKey: [...OUTBOX_KEY, query.status, query.topic ?? '', query.page, query.pageSize],
    queryFn: () => listOutbox(query),
    placeholderData: keepPreviousData,
  });
}

export function useOutboxEvent(id: string | null) {
  return useQuery({
    queryKey: [...OUTBOX_KEY, 'detail', id],
    queryFn: () => getOutboxEvent(id as string),
    enabled: Boolean(id),
  });
}

/** Retry one failed row; then refresh the outbox lists and the shared ops status. */
export function useRetryOutboxEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => retryOutboxEvent(id),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: OUTBOX_KEY }),
        queryClient.invalidateQueries({ queryKey: OPS_STATUS_KEY }),
      ]),
  });
}
