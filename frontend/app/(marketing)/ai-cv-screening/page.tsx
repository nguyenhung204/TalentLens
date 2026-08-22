import type { Metadata } from 'next';
import {
  CheckCircle,
  FileMagnifyingGlass,
  Gauge,
  ListChecks,
  MagnifyingGlass,
  Warning,
} from '@phosphor-icons/react/dist/ssr';
import { Hero, HeroVisual } from '@/components/marketing/hero';
import { FeatureGrid } from '@/components/marketing/feature-grid';
import { CtaBand } from '@/components/marketing/cta-band';
import { Section } from '@/components/marketing/container';
import { JsonLd } from '@/components/marketing/json-ld';
import { breadcrumbJsonLd } from '@/lib/json-ld';
import { SITE_URL } from '@/lib/site-config';

export const metadata: Metadata = {
  title: 'AI CV Screening: Automatic JD Matching',
  description:
    'Screen every CV against the job description automatically. See matched skills, missing must-haves, and a level-fit assessment in minutes, not hours.',
  alternates: { canonical: `${SITE_URL}/ai-cv-screening` },
  openGraph: {
    title: 'AI CV Screening | TalentLens',
    description:
      'Automatic JD matching, skill-gap detection, and level-fit assessment for every CV in your pipeline.',
    url: `${SITE_URL}/ai-cv-screening`,
    type: 'website',
  },
};

const CAPABILITIES = [
  {
    icon: <FileMagnifyingGlass size={20} weight="duotone" aria-hidden="true" />,
    title: 'Bulk CV import',
    description:
      'Drop dozens of PDFs into a campaign at once. Each CV is parsed into a structured profile: contact details, skills, experience, and education.',
  },
  {
    icon: <MagnifyingGlass size={20} weight="duotone" aria-hidden="true" />,
    title: 'Automatic JD matching',
    description:
      'Every CV is compared against the campaign job description the moment it is imported, no manual triggering required.',
  },
  {
    icon: <ListChecks size={20} weight="duotone" aria-hidden="true" />,
    title: 'Skill coverage, not keyword count',
    description:
      'Matched skills, thin evidence, and missing must-haves are reasoned from context, not a simple keyword scan of the PDF text.',
  },
  {
    icon: <Gauge size={20} weight="duotone" aria-hidden="true" />,
    title: 'Level-fit assessment',
    description:
      'Years of experience and seniority signals on the CV are compared against the level the JD asks for, with the reasoning shown, not just a verdict.',
  },
  {
    icon: <Warning size={20} weight="duotone" aria-hidden="true" />,
    title: 'Interview probes for gaps',
    description:
      'When a CV claim needs verification, the system suggests a targeted interview question to check it. Screening feeds directly into the interview stage.',
  },
  {
    icon: <CheckCircle size={20} weight="duotone" aria-hidden="true" />,
    title: 'Decision support, not decisions',
    description:
      'Screening output is evidence for HR to review, not an automatic reject. Every flagged gap links back to the CV text it came from.',
  },
];

export default function AiCvScreeningPage() {
  return (
    <>
      <JsonLd
        data={breadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'AI CV Screening', path: '/ai-cv-screening' },
        ])}
      />

      <Hero
        headline="Screen every CV against the job description, automatically"
        subtext="Stop reading CVs one by one against an open JD tab. TalentLens matches skills and flags gaps automatically."
        primaryCta={{ label: 'Get started', href: '/register' }}
        secondaryCta={{ label: 'See all features', href: '/features' }}
        visual={<HeroVisual />}
      />

      <Section className="border-t border-border">
        <FeatureGrid eyebrow="CV screening" title="What happens to every CV you import" items={CAPABILITIES} />
      </Section>

      <Section className="border-t border-border">
        <CtaBand
          title="Screen your current pipeline in minutes"
          description="Import your existing CVs into a campaign and see JD-matched results before you invite a single candidate to interview."
          ctaLabel="Get started"
          ctaHref="/register"
        />
      </Section>
    </>
  );
}
