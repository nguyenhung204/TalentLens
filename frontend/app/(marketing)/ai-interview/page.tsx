import type { Metadata } from 'next';
import {
  Brain,
  ChatCircleText,
  ClockCountdown,
  ShieldCheck,
  Translate,
  WaveformSlash,
} from '@phosphor-icons/react/dist/ssr';
import { Hero, HeroVisual } from '@/components/marketing/hero';
import { FeatureGrid } from '@/components/marketing/feature-grid';
import { CtaBand } from '@/components/marketing/cta-band';
import { Section } from '@/components/marketing/container';
import { JsonLd } from '@/components/marketing/json-ld';
import { breadcrumbJsonLd } from '@/lib/json-ld';
import { SITE_URL } from '@/lib/site-config';

export const metadata: Metadata = {
  title: 'AI Interview Platform: Structured, Scored, Recorded',
  description:
    'Run structured AI-conducted interviews with live transcription, consistent JD-aligned questions, and per-answer scoring. English and Vietnamese supported.',
  alternates: { canonical: `${SITE_URL}/ai-interview` },
  openGraph: {
    title: 'AI Interview Platform | TalentLens',
    description:
      'Structured AI interviews with live transcription, consistent questions, and per-answer scoring.',
    url: `${SITE_URL}/ai-interview`,
    type: 'website',
  },
};

const HOW_IT_WORKS = [
  {
    icon: <Brain size={20} weight="duotone" aria-hidden="true" />,
    title: 'Questions generated from the JD',
    description:
      'The system reads the job description and suggests a question set covering the skills that matter, which HR can edit before sending invites.',
  },
  {
    icon: <ChatCircleText size={20} weight="duotone" aria-hidden="true" />,
    title: 'Voice-based AI interviewer',
    description:
      'Candidates speak their answers to an AI interviewer in real time. Answers are transcribed live and evaluated against a rubric, not just keyword matched.',
  },
  {
    icon: <ClockCountdown size={20} weight="duotone" aria-hidden="true" />,
    title: 'On the candidate\u2019s schedule',
    description:
      'Interviews run asynchronously from an invite link, with no interviewer calendar to coordinate, and every candidate gets the same questions.',
  },
  {
    icon: <ShieldCheck size={20} weight="duotone" aria-hidden="true" />,
    title: 'Proctored by design',
    description:
      'Camera and screen-share are required for the interview to start, with fullscreen enforcement and violation tracking during the session.',
  },
  {
    icon: <WaveformSlash size={20} weight="duotone" aria-hidden="true" />,
    title: 'No scheduling back-and-forth',
    description:
      'Recruiters send one invite link per candidate. There is no round-trip of proposed time slots or interviewer availability to manage.',
  },
  {
    icon: <Translate size={20} weight="duotone" aria-hidden="true" />,
    title: 'English or Vietnamese',
    description:
      'Pick the interview language per campaign. The AI interviewer, question text, and candidate-facing pages all follow that choice.',
  },
];

export default function AiInterviewPage() {
  return (
    <>
      <JsonLd
        data={breadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'AI Interview', path: '/ai-interview' },
        ])}
      />

      <Hero
        headline="Interviews an AI conducts, and your team reviews"
        subtext="A consistent, JD-aligned interview for every candidate: recorded, transcribed, and scored, so the first-round decision has evidence behind it."
        primaryCta={{ label: 'Get started', href: '/register' }}
        secondaryCta={{ label: 'Talk to us about pricing', href: '/pricing' }}
        visual={<HeroVisual />}
      />

      <Section className="border-t border-border">
        <FeatureGrid eyebrow="How it works" title="From job description to scored transcript" items={HOW_IT_WORKS} />
      </Section>

      <Section className="border-t border-border">
        <CtaBand
          title="Run your first AI interview this week"
          description="Set up a campaign, invite your first candidate, and see the transcript and scoring the moment they finish."
          ctaLabel="Get started"
          ctaHref="/register"
        />
      </Section>
    </>
  );
}
