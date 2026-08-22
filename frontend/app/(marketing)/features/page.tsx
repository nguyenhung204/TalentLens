import type { Metadata } from 'next';
import {
  Brain,
  ChartBar,
  ClipboardText,
  MagnifyingGlass,
  ShieldCheck,
  Translate,
  UsersThree,
  VideoCamera,
} from '@phosphor-icons/react/dist/ssr';
import { FeatureGrid } from '@/components/marketing/feature-grid';
import { CtaBand } from '@/components/marketing/cta-band';
import { Section } from '@/components/marketing/container';
import { JsonLd } from '@/components/marketing/json-ld';
import { breadcrumbJsonLd } from '@/lib/json-ld';
import { SITE_URL } from '@/lib/site-config';

export const metadata: Metadata = {
  title: 'Features: AI Interviews, CV Screening, and Reporting',
  description:
    'Everything TalentLens ships today: AI-conducted interviews, automatic JD-matched CV screening, campaign management, proctoring, and evidence-based candidate reports.',
  alternates: { canonical: `${SITE_URL}/features` },
  openGraph: {
    title: 'TalentLens Features',
    description:
      'AI interviews, CV screening, campaign management, and evidence-based candidate reports in one platform.',
    url: `${SITE_URL}/features`,
    type: 'website',
  },
};

const CORE_FEATURES = [
  {
    icon: <Brain size={20} weight="duotone" aria-hidden="true" />,
    title: 'AI-conducted interviews',
    description:
      'A voice-based AI interviewer asks a consistent, JD-aligned question set, transcribes answers live, and scores each response against a rubric.',
  },
  {
    icon: <MagnifyingGlass size={20} weight="duotone" aria-hidden="true" />,
    title: 'JD-matched CV screening',
    description:
      'Every CV is compared to the job description automatically: matched skills, missing must-haves, and a level-fit assessment in one view.',
  },
  {
    icon: <UsersThree size={20} weight="duotone" aria-hidden="true" />,
    title: 'Campaign management',
    description:
      'Create a campaign from a job description, bulk-import CVs, generate candidate invite links, and track status across the whole pipeline.',
  },
  {
    icon: <ChartBar size={20} weight="duotone" aria-hidden="true" />,
    title: 'Evidence-based candidate reports',
    description:
      'Every score links back to the transcript moment or CV line that produced it, with a coverage matrix per skill instead of a single opaque number.',
  },
  {
    icon: <ShieldCheck size={20} weight="duotone" aria-hidden="true" />,
    title: 'Proctoring and integrity signals',
    description:
      'Camera, screen-share, and voice-cadence signals combine into a trust score, so reviewers know which sessions deserve a closer look.',
  },
  {
    icon: <VideoCamera size={20} weight="duotone" aria-hidden="true" />,
    title: 'Recorded sessions with chapters',
    description:
      'Interview recordings are split into chapters keyed to each question, so reviewing a candidate does not mean watching the whole session.',
  },
  {
    icon: <ClipboardText size={20} weight="duotone" aria-hidden="true" />,
    title: 'Shared question bank',
    description:
      'Build a reusable, bilingual library of interview questions with sample answers, then pick from it or let the system suggest matches per role.',
  },
  {
    icon: <Translate size={20} weight="duotone" aria-hidden="true" />,
    title: 'English and Vietnamese',
    description:
      'Set the interview language per campaign. Candidate-facing pages, questions, and the AI interviewer all follow the same language choice.',
  },
];

export default function FeaturesPage() {
  return (
    <>
      <JsonLd
        data={breadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'Features', path: '/features' },
        ])}
      />

      <Section className="pt-16 pb-8 sm:pt-20">
        <div className="mx-auto max-w-2xl px-6 text-center lg:px-8">
          <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-accent">
            Platform
          </p>
          <h1 className="mt-3 text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
            One platform, from first CV to final decision
          </h1>
          <p className="mt-5 text-base leading-relaxed text-muted">
            TalentLens connects CV screening, structured AI interviews, and candidate reporting so nothing gets re-typed or re-explained between steps.
          </p>
        </div>
      </Section>

      <Section className="border-t border-border">
        <FeatureGrid title="Core capabilities" items={CORE_FEATURES} />
      </Section>

      <Section className="border-t border-border">
        <CtaBand
          title="See it running on your own job description"
          ctaLabel="Get started"
          ctaHref="/register"
        />
      </Section>
    </>
  );
}
