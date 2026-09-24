import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePublishCampaignMutation } from '@/features/campaigns/queries';
import { candidateKeys } from '@/features/candidates/api';
import { campaignKeys } from '@/features/campaigns/queries';

// Mock the API - use vi.hoisted to avoid initialization order issues
const { publishCampaign: mockPublishCampaign } = vi.hoisted(() => {
  return { publishCampaign: vi.fn() };
});

vi.mock('@/features/campaigns/api', () => ({
  publishCampaign: mockPublishCampaign,
}));

describe('usePublishCampaignMutation', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });
    mockPublishCampaign.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  it('calls publishCampaign API with the correct campaignId', async () => {
    const { result } = renderHook(
      () => usePublishCampaignMutation('test-org-id'),
      { wrapper }
    );

    await result.current.mutateAsync('campaign-123');

    expect(mockPublishCampaign).toHaveBeenCalledWith('campaign-123');
  });

  it('invalidates campaigns list query on success', async () => {
    const invalidateSpy = vi.fn();
    const spyQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    // Override invalidateQueries to track calls
    spyQueryClient.invalidateQueries = vi.fn(invalidateSpy);

    const { result } = renderHook(
      () => usePublishCampaignMutation('test-org-id'),
      { wrapper: ({ children }) => <QueryClientProvider client={spyQueryClient}>{children}</QueryClientProvider> }
    );

    await result.current.mutateAsync('campaign-123');

    // Verify invalidateQueries was called with the campaigns list key
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: campaignKeys.list('test-org-id', 1, 10),
    });
  });

  it('invalidates candidates list query on success', async () => {
    const invalidateSpy = vi.fn();
    const spyQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    spyQueryClient.invalidateQueries = vi.fn(invalidateSpy);

    const { result } = renderHook(
      () => usePublishCampaignMutation('test-org-id'),
      { wrapper: ({ children }) => <QueryClientProvider client={spyQueryClient}>{children}</QueryClientProvider> }
    );

    await result.current.mutateAsync('campaign-123');

    // Verify invalidateQueries was called with the candidates list key
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: candidateKeys.list('test-org-id'),
    });
  });

  it('does not invalidate queries when organizationId is null', async () => {
    const invalidateSpy = vi.fn();
    const spyQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    spyQueryClient.invalidateQueries = vi.fn(invalidateSpy);

    const { result } = renderHook(
      () => usePublishCampaignMutation(null),
      { wrapper: ({ children }) => <QueryClientProvider client={spyQueryClient}>{children}</QueryClientProvider> }
    );

    await result.current.mutateAsync('campaign-123');

    // Verify invalidateQueries was never called since organizationId is null
    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});
