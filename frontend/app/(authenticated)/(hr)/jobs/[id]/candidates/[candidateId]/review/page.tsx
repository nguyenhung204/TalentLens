'use client';

import { useParams } from 'next/navigation';
import { CandidateReviewContent } from '@/components/report/candidate-review-content';

export default function CandidateReviewPage() {
  const { id: campaignId, candidateId } = useParams<{
    id: string;
    candidateId: string;
  }>();
  return <CandidateReviewContent campaignId={campaignId} candidateId={candidateId} />;
}
