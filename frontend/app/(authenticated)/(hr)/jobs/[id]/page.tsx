'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { Skeleton } from '@/components/ui/skeleton';
import { useJobDetail } from '@/features/campaigns/job-detail/use-job-detail';
import {
  JobHeaderSection,
  JobNextStepBanner,
} from '@/features/campaigns/job-detail/job-header-section';
import { JobJdSection } from '@/features/campaigns/job-detail/job-jd-section';
import { JobQuestionsSection } from '@/features/campaigns/job-detail/job-questions-section';
import { JobCvImportSection } from '@/features/campaigns/job-detail/job-cv-import-section';
import { JobCandidatesStrip } from '@/features/campaigns/job-detail/job-candidates-strip';

export default function CampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useI18n();
  const detail = useJobDetail(id);
  const { campaign, jd, isEditable } = detail;

  if (detail.loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (!campaign) {
    return (
      <div>
        <p className="text-[13px] text-destructive">{detail.error ?? t('common.notFound')}</p>
        <Link href="/jobs" className="mt-2 inline-block text-[13px] text-accent hover:underline">
          {t('common.back')}
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-0">
      <JobHeaderSection
        campaign={campaign}
        campaignExpired={detail.campaignExpired}
        deletingCampaign={detail.deletingCampaign}
        onDelete={() => void detail.handleDeleteCampaign()}
        onPublish={() => void detail.handlePublish()}
      />

      {detail.nextStep && (
        <JobNextStepBanner nextStep={detail.nextStep} onRun={detail.runNextStep} />
      )}

      {detail.error && (
        <p className="mb-6 text-[13px] text-destructive">{detail.error}</p>
      )}

      {jd && <JobJdSection jd={jd} isEditable={isEditable} editor={detail.jdEditor} />}

      {isEditable && (
        <JobQuestionsSection
          campaign={campaign}
          sentInviteCount={detail.sentInviteCount}
          state={detail.questions}
          onSave={() => void detail.handleSaveQuestions()}
          onClose={() => void detail.closeQuestionEditor()}
        />
      )}

      {isEditable && <JobCvImportSection campaignId={id} state={detail.cvImport} />}

      <JobCandidatesStrip campaignId={id} candidateCount={detail.candidateCount} />
    </div>
  );
}
