import { QueryClient } from '@tanstack/react-query';

/**
 * Shared React Query defaults for the HR portal.
 *
 * The live interview room deliberately does NOT use React Query — it is driven
 * by Socket.IO + Zustand. React Query is for request/response REST data
 * (campaigns, candidates, CV analysis, question bank) where caching,
 * background refetching and mutation invalidation remove a lot of manual
 * useState/useEffect glue.
 */
export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // HR data is not second-to-second critical; a short stale window keeps
        // navigation snappy while still refreshing on focus.
        staleTime: 30_000,
        retry: 1,
        refetchOnWindowFocus: true,
      },
      mutations: {
        retry: 0,
      },
    },
  });
}
