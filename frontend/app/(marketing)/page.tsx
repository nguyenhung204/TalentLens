import type { Metadata } from 'next';
import {
  Brain,
  ChartBar,
  ClipboardText,
  FileText,
  MagnifyingGlass,
  ShieldCheck,
  UsersThree,
  Waveform,
} from '@phosphor-icons/react/dist/ssr';
import { AuthRedirect } from '@/components/marketing/auth-redirect';
import { Hero } from '@/components/marketing/hero';
import { FeatureGrid, FeatureRow } from '@/components/marketing/feature-grid';
import { ProcessFlow } from '@/components/marketing/process-flow';
import { StatsBar } from '@/components/marketing/stats-bar';
import { CtaBand } from '@/components/marketing/cta-band';
import { Container, Section, SectionLabel, EditorialRule } from '@/components/marketing/container';
import { JsonLd } from '@/components/marketing/json-ld';
import { organizationJsonLd, softwareApplicationJsonLd } from '@/lib/json-ld';
import { SITE_DESCRIPTION, SITE_URL } from '@/lib/site-config';

export const metadata: Metadata = {
  title: 'TalentLens: AI Interview and CV Screening Platform',
  description: SITE_DESCRIPTION,
  alternates: { canonical: SITE_URL },
  openGraph: {
    title: 'TalentLens: AI Interview and CV Screening Platform',
    description: SITE_DESCRIPTION,
    url: SITE_URL,
    siteName: 'TalentLens',
    type: 'website',
  },
};

/* ─── Content ────────────────────────────────────────────────────────────── */

const PROCESS_STEPS = [
  {
    index: 1,
    title: 'Define the role',
    description:
      'Paste your job description. TalentLens extracts the competency model and builds a structured question set aligned to what the role actually requires.',
    icon: <ClipboardText weight="duotone" aria-hidden="true" />,
  },
  {
    index: 2,
    title: 'Screen CVs at scale',
    description:
      'Upload CVs in bulk. Each one is matched against your JD in seconds — skills mapped, gaps flagged, fit scored — before a human reads a single line.',
    icon: <MagnifyingGlass weight="duotone" aria-hidden="true" />,
  },
  {
    index: 3,
    title: 'Run AI interviews',
    description:
      'Candidates complete a structured voice interview on their own schedule. Consistent questions, live transcription, proctoring — every session the same.',
    icon: <Waveform weight="duotone" aria-hidden="true" />,
  },
  {
    index: 4,
    title: 'Review evidence',
    description:
      'Every score links back to the transcript moment and CV evidence that produced it. Make shortlist decisions on structured data, not gut feel.',
    icon: <ChartBar weight="duotone" aria-hidden="true" />,
  },
];

const STATS = [
  { figure: '< 30s', label: 'CV screened against your JD' },
  { figure: '100%', label: 'Consistent question set per role', qualifier: 'per campaign' },
  { figure: '5×', label: 'More candidates reviewed in the same time', qualifier: 'avg.' },
  { figure: '90d', label: 'Interview data retained, then auto-deleted', qualifier: 'GDPR' },
];

const CAPABILITIES = [
  {
    icon: <Brain weight="duotone" aria-hidden="true" />,
    title: 'AI interviews',
    description:
      'Structured, voice-based interviews conducted by an AI interviewer. Live transcription, consistent question sets per role, proctoring built in.',
    accent: true,
  },
  {
    icon: <MagnifyingGlass weight="duotone" aria-hidden="true" />,
    title: 'CV screening',
    description:
      'Every CV is matched against the job description automatically. A skills-coverage breakdown gives recruiters a clear picture in minutes.',
  },
  {
    icon: <UsersThree weight="duotone" aria-hidden="true" />,
    title: 'Campaign management',
    description:
      'Run multiple hiring campaigns in parallel: import CVs in bulk, generate invite links, and track candidates through one connected pipeline.',
  },
  {
    icon: <ChartBar weight="duotone" aria-hidden="true" />,
    title: 'Evidence-based reports',
    description:
      'Every candidate report links scores to the exact transcript moment and CV evidence that produced them. Nothing is a black box.',
  },
  {
    icon: <ShieldCheck weight="duotone" aria-hidden="true" />,
    title: 'Proctoring and integrity',
    description:
      'Camera, screen, and voice signals feed a trust score. Spot irregularities without watching every recording end to end.',
  },
  {
    icon: <FileText weight="duotone" aria-hidden="true" />,
    title: 'Bilingual by default',
    description:
      'Interviews, question banks, and candidate-facing pages run in English or Vietnamese — chosen per campaign, not per account.',
  },
];

const AUDIENCE_SPLITS = [
  {
    title: 'For recruiters and HR teams',
    description:
      'Launch a campaign, import CVs, and receive a shortlist with AI-conducted interviews already scored. From JD to shortlist without the manual bottleneck.',
    cta: { label: 'Explore recruiter workflows', href: '/for-recruiters' },
  },
  {
    title: 'For candidates',
    description:
      'Complete a structured interview on your own schedule, with clear device checks and full consent review before anything is recorded.',
    cta: { label: 'How the interview works', href: '/for-candidates' },
  },
];

/* ─── Page ───────────────────────────────────────────────────────────────── */

export default function HomePage() {
  return (
    <>
      <AuthRedirect />
      <JsonLd data={organizationJsonLd()} />
      <JsonLd data={softwareApplicationJsonLd()} />

      {/* ── 1. Hero ──────────────────────────────────────────────────────── */}
      <Hero
        eyebrow="AI-powered hiring intelligence"
        headline={
          <>
            Hire with<br />
            <em>clarity</em> and speed
          </>
        }
        subtext="Structured AI interviews, automatic CV screening, and evidence-based candidate reports — for recruiting teams who need to move fast without losing rigor."
        primaryCta={{ label: 'Start free', href: '/register' }}
        secondaryCta={{ label: 'See how it works', href: '#how-it-works' }}
      />

      {/* ── 2. Stats strip ───────────────────────────────────────────────── */}
      <StatsBar stats={STATS} />

      {/* ── 3. How it works ──────────────────────────────────────────────── */}
      <Section id="how-it-works" className="border-t border-border">
        <ProcessFlow
          eyebrow="The workflow"
          title="From job description to shortlist, without the manual work"
          steps={PROCESS_STEPS}
        />
      </Section>

      <EditorialRule />

      {/* ── 4. The problem framing ───────────────────────────────────────── */}
      <Section>
        <Container>
          {/* Editorial marquee — a large typographic statement, no icon cards */}
          <div className="grid grid-cols-1 gap-14 lg:grid-cols-[1fr_1px_1fr_1px_1fr]">

            <ProblemItem
              number="01"
              title="Screening takes too long"
              body="Manually reading hundreds of CVs against a job description does not scale. TalentLens matches every CV to the JD in seconds and flags real skill gaps — not keyword misses."
            />

            {/* Vertical hairline divider */}
            <div className="hidden w-px self-stretch bg-border lg:block" aria-hidden="true" />

            <ProblemItem
              number="02"
              title="Interview quality varies"
              body="The same role gets asked different questions by different interviewers. TalentLens generates a consistent, JD-aligned question set for every candidate, every campaign."
            />

            <div className="hidden w-px self-stretch bg-border lg:block" aria-hidden="true" />

            <ProblemItem
              number="03"
              title="Decisions rely on gut feel"
              body="Recorded transcripts, scored answers, and a skill-coverage matrix give hiring teams evidence to point to — not just a rating out of ten."
            />

          </div>
        </Container>
      </Section>

      <EditorialRule />

      {/* ── 5. Full capability grid ──────────────────────────────────────── */}
      <Section>
        <FeatureGrid
          eyebrow="The platform"
          title="Everything from first CV to final decision"
          description="One platform covers CV screening, structured AI interviews, and candidate evaluation — connected by design, not bolted together."
          items={CAPABILITIES}
        />
      </Section>

      <EditorialRule />

      {/* ── 6. Audience split ────────────────────────────────────────────── */}
      <Section>
        <Container className="mb-10">
          <SectionLabel>Who it&apos;s for</SectionLabel>
          <h2 className="mt-4 text-[1.875rem] font-semibold tracking-tight text-foreground sm:text-[2.25rem] leading-[1.15]">
            Built for both sides of the interview
          </h2>
        </Container>
        <FeatureRow items={AUDIENCE_SPLITS} />
      </Section>

      <EditorialRule />

      {/* ── 7. Closing CTA ───────────────────────────────────────────────── */}
      <Section>
        <CtaBand
          title="Start your first campaign today"
          description="Set up a job description, invite candidates, and let TalentLens run the first round of interviews. No setup fee. No long contract."
          ctaLabel="Get started free"
          ctaHref="/register"
          secondaryLabel="Talk to the team"
          secondaryHref="/contact"
        />
      </Section>

    </>
  );
}

/* ─── Local component: problem-framing item ──────────────────────────────── */

function ProblemItem({
  number,
  title,
  body,
}: {
  number: string;
  title: string;
  body: string;
}) {
  return (
    <div>
      <span className="text-figure text-[11px] font-medium uppercase tracking-[0.14em] text-accent/60">
        {number}
      </span>
      <h3 className="mt-3 text-[17px] font-semibold leading-snug text-foreground">
        {title}
      </h3>
      <div className="mt-2 h-px w-6 bg-border" aria-hidden="true" />
      <p className="mt-3 text-[13px] leading-[1.7] text-muted">{body}</p>
    </div>
  );
}
