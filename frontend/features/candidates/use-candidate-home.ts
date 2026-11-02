'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { listMyInterviewHistory, getMyProfile, updateMyProfile } from './home-api';
import type { InterviewHistoryItem, UserProfile } from './types';

export type CandidateTab = 'interviews' | 'profile' | 'guide';

export interface ProfileFeedback {
  type: 'success' | 'error';
  message: string;
}

/** State + handlers for the candidate home page (history, profile edit, tabs). */
export function useCandidateHome() {
  const { t } = useI18n();

  const [activeTab, setActiveTab] = useState<CandidateTab>('interviews');

  // History state
  const [history, setHistory] = useState<InterviewHistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState(false);

  // Profile state
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [bio, setBio] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<ProfileFeedback | null>(
    null,
  );

  useEffect(() => {
    void listMyInterviewHistory()
      .then((response) => setHistory(response.items))
      .catch(() => setHistoryError(true))
      .finally(() => setLoadingHistory(false));

    void getMyProfile()
      .then((data) => {
        setProfile(data);
        setFullName(data.full_name ?? '');
        setPhone(data.phone ?? '');
        setBio(data.bio ?? '');
      })
      .catch(() => {
        // Fallback for new accounts
      });
  }, []);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    setProfileFeedback(null);

    try {
      const updated = await updateMyProfile({
        full_name: fullName.trim(),
        phone: phone.trim() || null,
        bio: bio.trim() || null,
      });

      if (!updated) {
        throw new Error(t('candidateHome.profileError'));
      }

      setProfile(updated);
      setIsEditing(false);
      setProfileFeedback({
        type: 'success',
        message: t('candidateHome.profileSaved'),
      });
    } catch (err) {
      setProfileFeedback({
        type: 'error',
        message:
          err instanceof Error ? err.message : t('candidateHome.profileError'),
      });
    } finally {
      setSavingProfile(false);
    }
  }

  function startEditing() {
    setFullName(profile?.full_name ?? '');
    setPhone(profile?.phone ?? '');
    setBio(profile?.bio ?? '');
    setProfileFeedback(null);
    setIsEditing(true);
  }

  function cancelEditing() {
    setIsEditing(false);
    setProfileFeedback(null);
  }

  return {
    activeTab,
    setActiveTab,
    history,
    loadingHistory,
    historyError,
    profile,
    isEditing,
    fullName,
    setFullName,
    phone,
    setPhone,
    bio,
    setBio,
    savingProfile,
    profileFeedback,
    handleSaveProfile,
    startEditing,
    cancelEditing,
  };
}

export type CandidateHome = ReturnType<typeof useCandidateHome>;
