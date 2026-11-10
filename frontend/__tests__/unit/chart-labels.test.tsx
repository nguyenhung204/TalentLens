import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render } from '@testing-library/react';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { estimateLabelWidth, fitLabel } from '@/features/dashboard/chart-parts';
import { AXIS_WIDTH, CampaignTick } from '@/features/dashboard/fit-distribution-chart';
import { FunnelBar } from '@/features/dashboard/funnel-chart';

const MAX = 144;
const FONT = 11;
const FAMILY = '\u{1F468}‍\u{1F469}‍\u{1F467}';

describe('fitLabel', () => {
  it.each([
    ['A'.repeat(200)],
    ['\u{1F642}'.repeat(60)],
    ['漢'.repeat(80)],
  ])('AC3.3: a hostile name fits %#', (text) => {
    const out = fitLabel(text, MAX, FONT);
    expect(out.endsWith('…')).toBe(true);
    expect(estimateLabelWidth(out, FONT)).toBeLessThanOrEqual(MAX);
  });

  it('keeps short labels as they are', () => {
    expect(fitLabel('Backend', MAX, FONT)).toBe('Backend');
    expect(fitLabel('', MAX, FONT)).toBe('');
  });

  it('never splits a joined emoji (family of three)', () => {
    const out = fitLabel(`${FAMILY.repeat(40)}`, MAX, FONT);
    const body = out.slice(0, -1);
    expect(body.length).toBeGreaterThan(0);
    expect(body.length % FAMILY.length).toBe(0);
    expect(out.endsWith('…')).toBe(true);
  });
});

describe('CampaignTick', () => {
  it('AC3.3: clipped <svg> as wide as the axis minus padding, with the full name in <title>', () => {
    const full = 'A'.repeat(200);
    const { container } = render(
      <svg><CampaignTick x={AXIS_WIDTH} y={20} payload={{ value: full }} /></svg>,
    );
    const clip = container.querySelector('svg svg') as SVGElement;
    expect(clip.getAttribute('overflow')).toBe('hidden');
    expect(clip.getAttribute('width')).toBe(String(AXIS_WIDTH - 16));
    expect(clip.querySelector('title')?.textContent).toBe(full);
    expect(clip.querySelector('text')?.textContent).toMatch(/…$/);
  });
});

describe('FunnelBar', () => {
  const props = {
    x: 0,
    y: 0,
    height: 24,
    payload: { stage: 'invited' as const, label: 'Invited', text: '0' },
    ariaLabel: (label: string, text: string) => `${label} ${text}`,
  };

  it('AC3.5: a zero-width bar still gets a focus area of at least 24 px and stays a keyboard link', () => {
    const onOpen = vi.fn();
    const { container, getByRole } = render(<svg><FunnelBar {...props} width={0} onOpen={onOpen} /></svg>);
    const rect = container.querySelector('rect[fill="transparent"]') as SVGRectElement;
    expect(Number(rect.getAttribute('width'))).toBeGreaterThanOrEqual(24);
    const link = getByRole('link');
    expect(link).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(link, { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledWith('invited');
  });

  it('a wide bar keeps its own width', () => {
    const { container } = render(<svg><FunnelBar {...props} width={200} onOpen={vi.fn()} /></svg>);
    expect(Number((container.querySelector('rect[fill="transparent"]') as Element).getAttribute('width'))).toBe(200);
  });
});
