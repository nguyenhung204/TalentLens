import Link from 'next/link';
import { Check } from '@phosphor-icons/react/dist/ssr';
import { Button } from '@/components/ui/button';
import { Container } from './container';

export interface PricingTier {
  name: string;
  price: string;
  priceNote?: string;
  description: string;
  features: string[];
  ctaLabel: string;
  ctaHref: string;
  highlighted?: boolean;
}

export function PricingTable({ tiers }: { tiers: PricingTier[] }) {
  return (
    <Container>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {tiers.map((tier) => (
          <div
            key={tier.name}
            className={`flex flex-col rounded-xl border p-8 ${
              tier.highlighted
                ? 'border-accent bg-accent-subtle/40 shadow-md'
                : 'border-border bg-surface'
            }`}
          >
            <h3 className="text-base font-semibold text-foreground">{tier.name}</h3>
            <div className="mt-3 flex items-baseline gap-1.5">
              <span className="text-3xl font-semibold tracking-tight text-foreground">
                {tier.price}
              </span>
              {tier.priceNote && (
                <span className="text-[13px] text-muted">{tier.priceNote}</span>
              )}
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-muted">{tier.description}</p>

            <ul className="mt-6 flex-1 space-y-2.5">
              {tier.features.map((feature) => (
                <li key={feature} className="flex items-start gap-2 text-[13px] text-foreground/90">
                  <Check size={15} className="mt-0.5 shrink-0 text-accent" weight="bold" aria-hidden="true" />
                  {feature}
                </li>
              ))}
            </ul>

            <Button
              className="mt-8 w-full"
              variant={tier.highlighted ? 'primary' : 'secondary'}
              asChild
            >
              <Link href={tier.ctaHref}>{tier.ctaLabel}</Link>
            </Button>
          </div>
        ))}
      </div>
    </Container>
  );
}
