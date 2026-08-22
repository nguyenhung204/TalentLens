import type { Metadata } from 'next';
import { PricingTable, type PricingTier } from '@/components/marketing/pricing-table';
import { CtaBand } from '@/components/marketing/cta-band';
import { Section, Container } from '@/components/marketing/container';
import { JsonLd } from '@/components/marketing/json-ld';
import { breadcrumbJsonLd } from '@/lib/json-ld';
import { SITE_URL } from '@/lib/site-config';

export const metadata: Metadata = {
  title: 'Pricing',
  description:
    'TalentLens pricing for teams running AI interviews and CV screening. Start free, scale to a team or enterprise plan as your hiring volume grows.',
  alternates: { canonical: `${SITE_URL}/pricing` },
  openGraph: {
    title: 'TalentLens Pricing',
    description: 'Start free, scale as your hiring volume grows.',
    url: `${SITE_URL}/pricing`,
    type: 'website',
  },
};

// TODO: Replace placeholder tier names/limits/prices with TalentLens' actual
// commercial plans before launch. Structure and copy voice are final; the
// numbers below are illustrative only and must not be treated as real
// pricing commitments.
const TIERS: PricingTier[] = [
  {
    name: 'Starter',
    price: 'Free',
    description: 'For a single recruiter trying TalentLens on one active campaign.',
    features: [
      '1 active campaign',
      'Up to 25 candidates per campaign',
      'AI interviews in English or Vietnamese',
      'Standard CV screening',
    ],
    ctaLabel: 'Get started free',
    ctaHref: '/register',
  },
  {
    name: 'Team',
    price: 'Contact us',
    priceNote: 'billed per seat',
    description: 'For recruiting teams running multiple campaigns at once.',
    features: [
      'Unlimited active campaigns',
      'Unlimited candidates',
      'Shared question bank across the org',
      'Full candidate reports with proctoring signals',
      'Multiple HR seats per organization',
    ],
    ctaLabel: 'Talk to sales',
    ctaHref: '/register',
    highlighted: true,
  },
  {
    name: 'Enterprise',
    price: 'Custom',
    description: 'For organizations with compliance, SSO, or volume requirements.',
    features: [
      'Everything in Team',
      'Custom data retention policy',
      'Dedicated onboarding',
      'Priority support',
    ],
    ctaLabel: 'Talk to sales',
    ctaHref: '/register',
  },
];

export default function PricingPage() {
  return (
    <>
      <JsonLd
        data={breadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'Pricing', path: '/pricing' },
        ])}
      />

      <Section className="pt-16 pb-8 sm:pt-20">
        <Container className="text-center">
          <h1 className="text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
            Simple pricing, built to scale with hiring volume
          </h1>
          <p className="mx-auto mt-5 max-w-xl text-base leading-relaxed text-muted">
            Start free on a single campaign. Move to a team plan when you need more seats, more campaigns, and the full candidate report.
          </p>
        </Container>
      </Section>

      <Section className="border-t border-border">
        <PricingTable tiers={TIERS} />
      </Section>

      <Section className="border-t border-border">
        <CtaBand
          title="Not sure which plan fits?"
          description="Tell us about your hiring volume and we'll recommend a plan."
          ctaLabel="Talk to sales"
          ctaHref="/register"
        />
      </Section>
    </>
  );
}
