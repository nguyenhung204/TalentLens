import type { Metadata } from 'next';
import {
  Briefcase,
  ChartBar,
  ClipboardText,
  Kanban,
  MagnifyingGlass,
  UsersThree,
} from '@phosphor-icons/react/dist/ssr';
import { Hero, HeroVisual } from '@/components/marketing/hero';
import { FeatureGrid } from '@/components/marketing/feature-grid';
import { CtaBand } from '@/components/marketing/cta-band';
import { Section } from '@/components/marketing/container';
import { JsonLd } from '@/components/marketing/json-ld';
import { breadcrumbJsonLd } from '@/lib/json-ld';
import { SITE_URL } from '@/lib/site-config';

export const metadata: Metadata = {
  title: 'For Recruiters: Run More Campaigns, Faster',
  description:
    'Create a campaign from a JD, bulk-import CVs, and let AI interviews handle the first round. Built for recruiting teams running multiple hiring campaigns at once.',
  alternates: { canonical: `${SITE_URL}/for-recruiters` },
  openGraph: {
    title: 'TalentLens for Recruiters',
    description: 'Run campaigns, screen CVs, and review AI-scored interviews from one pipeline.',
    url: `${SITE_URL}/for-recruiters`,
    type: 'website',
  },
};

const WORKFLOW = [
  {
    icon: <Briefcase size={20} weight="duotone" aria-hidden="true" />,
    title: 'Create a campaign from the JD',
    description:
      'Paste the job description and company context. TalentLens extracts the competencies it needs to generate and score interview questions.',
  },
  {
    icon: <MagnifyingGlass size={20} weight="duotone" aria-hidden="true" />,
    title: 'Bulk-import and screen CVs',
    description:
      'Drop in every CV for the role. Each one is matched to the JD automatically, with gaps and strengths shown before you invite anyone.',
  },
  {
    icon: <UsersThree size={20} weight="duotone" aria-hidden="true" />,
    title: 'Send invite links',
    description:
      'Generate a candidate invite link per person. Candidates complete the interview on their own schedule, with no coordination needed on your side.',
  },
  {
    icon: <Kanban size={20} weight="duotone" aria-hidden="true" />,
    title: 'Review one pipeline',
    description:
      'Track every candidate across every campaign your organization is running, with status, CV fit, and interview score in the same table.',
  },
  {
    icon: <ChartBar size={20} weight="duotone" aria-hidden="true" />,
    title: 'Read the evidence, not just a score',
    description:
      'Open a candidate report to see the transcript segment behind each score and the CV line behind each flagged skill gap.',
  },
  {
    icon: <ClipboardText size={20} weight="duotone" aria-hidden="true" />,
    title: 'Reuse a shared question bank',
    description:
      'Build a bilingual library of interview questions once, then reuse or let the system suggest matches for the next campaign.',
  },
];

export default function ForRecruitersPage() {
  return (
    <>
      <JsonLd
        data={breadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'For Recruiters', path: '/for-recruiters' },
        ])}
      />

      <Hero
        headline="Run more hiring campaigns without more headcount"
        subtext="TalentLens handles CV screening and first-round interviews so your team spends time on the candidates worth a real conversation."
        primaryCta={{ label: 'Get started', href: '/register' }}
        secondaryCta={{ label: 'See CV screening', href: '/ai-cv-screening' }}
        visual={<HeroVisual />}
      />

      <Section className="border-t border-border">
        <FeatureGrid eyebrow="Workflow" title="From job description to shortlist" items={WORKFLOW} />
      </Section>

      <Section className="border-t border-border">
        <CtaBand
          title="Set up your first campaign"
          description="It takes one job description and a batch of CVs to see the full pipeline in action."
          ctaLabel="Get started"
          ctaHref="/register"
        />
      </Section>
    </>
  );
}
