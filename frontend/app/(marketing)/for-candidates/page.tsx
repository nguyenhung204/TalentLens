import type { Metadata } from 'next';
import {
  CalendarBlank,
  CheckCircle,
  DeviceMobileCamera,
  Lock,
  Microphone,
  Translate,
} from '@phosphor-icons/react/dist/ssr';
import { Hero, HeroVisual } from '@/components/marketing/hero';
import { FeatureGrid } from '@/components/marketing/feature-grid';
import { CtaBand } from '@/components/marketing/cta-band';
import { Section } from '@/components/marketing/container';
import { JsonLd } from '@/components/marketing/json-ld';
import { breadcrumbJsonLd } from '@/lib/json-ld';
import { SITE_URL } from '@/lib/site-config';

export const metadata: Metadata = {
  title: 'For Candidates: What to Expect in an AI Interview',
  description:
    'What happens when you receive a TalentLens interview invite: device checks, consent, and a structured AI-conducted interview at your own pace.',
  alternates: { canonical: `${SITE_URL}/for-candidates` },
  openGraph: {
    title: 'TalentLens for Candidates',
    description: 'Device checks, clear consent, and a structured interview at your own pace.',
    url: `${SITE_URL}/for-candidates`,
    type: 'website',
  },
};

const WHAT_TO_EXPECT = [
  {
    icon: <CalendarBlank size={20} weight="duotone" aria-hidden="true" />,
    title: 'On your own schedule',
    description:
      'Your invite link stays open until it expires. Start the interview whenever you have roughly 20–30 minutes and a quiet spot.',
  },
  {
    icon: <Lock size={20} weight="duotone" aria-hidden="true" />,
    title: 'Clear consent before anything records',
    description:
      'You see exactly what will be recorded (microphone, camera, and screen) and why, before you agree to start.',
  },
  {
    icon: <DeviceMobileCamera size={20} weight="duotone" aria-hidden="true" />,
    title: 'Device check first',
    description:
      'Test your microphone and camera before the interview starts, so a technical issue doesn\u2019t cost you an answer.',
  },
  {
    icon: <Microphone size={20} weight="duotone" aria-hidden="true" />,
    title: 'Speak your answers naturally',
    description:
      'An AI interviewer asks each question and listens to your spoken answer. There is no typing, and no re-recording once you answer.',
  },
  {
    icon: <Translate size={20} weight="duotone" aria-hidden="true" />,
    title: 'In the language the role uses',
    description:
      'The interview runs in English or Vietnamese, set by the hiring team for that role, and stays the same language throughout.',
  },
  {
    icon: <CheckCircle size={20} weight="duotone" aria-hidden="true" />,
    title: 'Evaluated on substance',
    description:
      'Your answers are scored against what a strong answer covers, and your CV is compared to the role on its own merits.',
  },
];

export default function ForCandidatesPage() {
  return (
    <>
      <JsonLd
        data={breadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'For Candidates', path: '/for-candidates' },
        ])}
      />

      <Hero
        headline="Invited to a TalentLens interview? Here's what to expect"
        subtext="A structured, recorded interview you complete on your own time, with clear consent and a device check before anything starts."
        primaryCta={{ label: 'Get started', href: '/register' }}
        secondaryCta={{ label: 'Read the FAQ', href: '/faq' }}
        visual={<HeroVisual />}
      />

      <Section className="border-t border-border">
        <FeatureGrid eyebrow="What to expect" title="Before, during, and after the interview" items={WHAT_TO_EXPECT} />
      </Section>

      <Section className="border-t border-border">
        <CtaBand
          title="Already have an invite link?"
          description="Open the link your recruiter sent you to review your invitation and start the device check."
          ctaLabel="Sign in"
          ctaHref="/login"
        />
      </Section>
    </>
  );
}
