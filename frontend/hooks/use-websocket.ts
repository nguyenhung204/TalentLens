'use client';

import { useEffect, useState, useRef } from 'react';
import {
  useWsStore,
  type CampaignUpdatedPayload,
  type CandidateUpdatedPayload,
  type CvAnalysisProgressPayload,
} from '@/stores/ws-store';
import { useQueryClient } from '@tanstack/react-query';
import { campaignKeys } from '@/features/campaigns/queries';
import { candidateKeys } from '@/features/candidates/api';
import { hrKeys } from '@/features/hr-views/queries';

/**
 * Listen to CV analysis progress for a single file.
 *
 * Uses the shared ws-store socket (acquire/release ref-counting) so multiple
 * mounts are safe, and stores the latest payload in local state so the
 * component re-renders when new progress events arrive.
 */
export function useCvAnalysisProgress(fileId?: string): {
  progress: CvAnalysisProgressPayload | null;
  isConnected: boolean;
} {
  const [progress, setProgress] = useState<CvAnalysisProgressPayload | null>(null);
  const isConnected = useWsStore((s) => s.isConnected);
  const acquire = useWsStore((s) => s.acquire);
  const onCvAnalysisProgress = useWsStore((s) => s.onCvAnalysisProgress);

  // Reset progress when the target file changes — prevents stale state from
  // a previous fileId bleeding into a new analysis run.
  const prevFileIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (prevFileIdRef.current !== fileId) {
      prevFileIdRef.current = fileId;
      setProgress(null);
    }
  }, [fileId]);

  useEffect(() => {
    if (!fileId) return;

    const release = acquire();
    const off = onCvAnalysisProgress((p) => {
      if (p.fileId !== fileId) return;
      setProgress(p);
    });

    return () => {
      off();
      release();
    };
  }, [fileId, acquire, onCvAnalysisProgress]);

  return { progress, isConnected };
}

/**
 * Track progress across a list of CV file ids (e.g. bulk import).
 */
export function useCvAnalysisProgressBulk(fileIds: string[]): {
  progressMap: Record<string, CvAnalysisProgressPayload>;
  getProgress: (fileId: string) => CvAnalysisProgressPayload | undefined;
  isConnected: boolean;
} {
  const [progressMap, setProgressMap] = useState<Record<string, CvAnalysisProgressPayload>>({});
  const isConnected = useWsStore((s) => s.isConnected);
  const acquire = useWsStore((s) => s.acquire);
  const onCvAnalysisProgress = useWsStore((s) => s.onCvAnalysisProgress);

  // Track the id set so we can filter in O(1) without re-running the listener.
  const idSetRef = useRef(new Set<string>(fileIds));
  useEffect(() => {
    idSetRef.current = new Set(fileIds);
  }, [fileIds]);

  useEffect(() => {
    if (fileIds.length === 0) return;

    const release = acquire();
    const off = onCvAnalysisProgress((p) => {
      if (!idSetRef.current.has(p.fileId)) return;
      setProgressMap((prev) => ({ ...prev, [p.fileId]: p }));
    });

    return () => {
      off();
      release();
    };
  }, [fileIds, acquire, onCvAnalysisProgress]);

  const getProgress = (fileId: string) => progressMap[fileId];

  return { progressMap, getProgress, isConnected };
}

/**
 * Listen to status updates for a specific campaign.
 *
 * Subscribes to the `campaign:<id>` room on the server so updates from other
 * HR users in the same org propagate live.
 */
export function useCampaignUpdates(campaignId?: string): {
  campaign: CampaignUpdatedPayload | null;
  isConnected: boolean;
} {
  const [campaign, setCampaign] = useState<CampaignUpdatedPayload | null>(null);
  const isConnected = useWsStore((s) => s.isConnected);
  const acquire = useWsStore((s) => s.acquire);
  const subscribeToCampaign = useWsStore((s) => s.subscribeToCampaign);
  const unsubscribeFromCampaign = useWsStore((s) => s.unsubscribeFromCampaign);
  const onCampaignUpdated = useWsStore((s) => s.onCampaignUpdated);

  useEffect(() => {
    if (!campaignId) return;

    const release = acquire();
    subscribeToCampaign(campaignId);
    const off = onCampaignUpdated((p) => {
      if (p.campaignId !== campaignId) return;
      setCampaign(p);
    });

    return () => {
      off();
      unsubscribeFromCampaign(campaignId);
      release();
    };
  }, [campaignId, acquire, subscribeToCampaign, unsubscribeFromCampaign, onCampaignUpdated]);

  return { campaign, isConnected };
}

/**
 * Listen to status updates for a specific candidate.
 */
export function useCandidateUpdates(candidateId?: string): {
  candidate: CandidateUpdatedPayload | null;
  isConnected: boolean;
} {
  const [candidate, setCandidate] = useState<CandidateUpdatedPayload | null>(null);
  const isConnected = useWsStore((s) => s.isConnected);
  const acquire = useWsStore((s) => s.acquire);
  const subscribeToCandidate = useWsStore((s) => s.subscribeToCandidate);
  const unsubscribeFromCandidate = useWsStore((s) => s.unsubscribeFromCandidate);
  const onCandidateUpdated = useWsStore((s) => s.onCandidateUpdated);

  useEffect(() => {
    if (!candidateId) return;

    const release = acquire();
    subscribeToCandidate(candidateId);
    const off = onCandidateUpdated((p) => {
      if (p.candidateId !== candidateId) return;
      setCandidate(p);
    });

    return () => {
      off();
      unsubscribeFromCandidate(candidateId);
      release();
    };
  }, [candidateId, acquire, subscribeToCandidate, unsubscribeFromCandidate, onCandidateUpdated]);

  return { candidate, isConnected };
}

/**
 * Listen to campaign updates and invalidate React Query cache.
 *
 * This hook listens for campaign.updated WebSocket events and invalidates
 * the campaigns list and candidates list queries so the UI updates without
 * requiring a page reload.
 */
export function useInvalidateOnCampaignUpdate(campaignId?: string): void {
  const queryClient = useQueryClient();
  const isConnected = useWsStore((s) => s.isConnected);
  const acquire = useWsStore((s) => s.acquire);
  const subscribeToCampaign = useWsStore((s) => s.subscribeToCampaign);
  const unsubscribeFromCampaign = useWsStore((s) => s.unsubscribeFromCampaign);
  const onCampaignUpdated = useWsStore((s) => s.onCampaignUpdated);

  useEffect(() => {
    if (!campaignId) return;

    const release = acquire();
    subscribeToCampaign(campaignId);
    const off = onCampaignUpdated((p) => {
      if (p.campaignId !== campaignId) return;
      // Invalidate both campaigns and candidates queries on update
      void queryClient.invalidateQueries({ queryKey: campaignKeys.all });
      void queryClient.invalidateQueries({ queryKey: candidateKeys.all });
      void queryClient.invalidateQueries({ queryKey: hrKeys.all });
    });

    return () => {
      off();
      unsubscribeFromCampaign(campaignId);
      release();
    };
  }, [campaignId, acquire, subscribeToCampaign, unsubscribeFromCampaign, onCampaignUpdated, queryClient]);
}
