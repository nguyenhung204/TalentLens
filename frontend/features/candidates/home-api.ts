import { apiFetch, apiJson } from '@/lib/api-client';
import type {
  InterviewHistoryItem,
  UpdateUserProfileInput,
  UserProfile,
} from './types';

/** The candidate's own interview history (first page, newest per gateway order). */
export function listMyInterviewHistory(pageSize = 50) {
  return apiJson<{ items: InterviewHistoryItem[] }>(
    `/history?page=1&pageSize=${pageSize}`,
  );
}

export function getMyProfile() {
  return apiJson<UserProfile>('/users/profile');
}

/** Resolves to the saved profile, or null when the gateway rejects the update. */
export async function updateMyProfile(
  input: UpdateUserProfileInput,
): Promise<UserProfile | null> {
  const response = await apiFetch('/users/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) return null;
  return (await response.json()) as UserProfile;
}
