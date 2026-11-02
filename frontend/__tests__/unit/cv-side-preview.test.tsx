import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

// Characterization test for CvSidePreview: what it loads and how it renders.

const client = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/api-client', () => client);
vi.mock('@/components/cv-profile-preview', () => ({
  CvProfileDetail: ({ preview }: { preview: unknown }) => (
    <pre data-testid="cv-detail">{JSON.stringify(preview)}</pre>
  ),
}));

import { I18nProvider, translate } from '@/lib/i18n';
import { CvSidePreview } from '@/components/cv-side-preview';

const en = (key: string) => translate('en', key);
const ok = (body: unknown) => ({ ok: true, json: async () => body }) as unknown as Response;
const bad = () => ({ ok: false, json: async () => ({}) }) as unknown as Response;

function mount(props: Partial<React.ComponentProps<typeof CvSidePreview>> = {}) {
  return render(
    <I18nProvider forcedLocale="en">
      <CvSidePreview fileId="f1" {...props} />
    </I18nProvider>,
  );
}

describe('CvSidePreview', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('loads cv + download url, normalizes structured data, renders parsed tab', async () => {
    client.apiFetch.mockImplementation(async (p: string) =>
      p === '/cv/f1'
        ? ok({
            original_filename: 'cv.pdf',
            structured_data: { summary: ['s', ' '], skills: ['Go', 5, null], experience: 'x' },
          })
        : ok({ download_url: 'https://files/x.pdf' }),
    );
    const { container } = mount({ highlightTerms: ['Go'] });
    expect(screen.getByText(en('common.loading'))).toBeTruthy();
    const detail = await screen.findByTestId('cv-detail');
    expect(JSON.parse(detail.textContent!)).toEqual({
      summary: ['s'],
      skills: ['Go', '5'],
      experience: [],
      education: [],
      projects: [],
      contact_info: [],
    });
    expect(screen.getByText('cv.pdf')).toBeTruthy();
    expect(client.apiFetch).toHaveBeenCalledWith('/cv/f1');
    expect(client.apiFetch).toHaveBeenCalledWith('/files/f1/download-url');
    expect(container.innerHTML).toMatchSnapshot();
  });

  it('pdf tab uses the url with a search fragment from the active term/evidence', async () => {
    client.apiFetch.mockImplementation(async (p: string) =>
      p === '/cv/f1' ? ok({ structured_data: null }) : ok({ download_url: 'https://files/x.pdf' }),
    );
    mount({ activeTerm: 'Go' });
    await waitFor(() => expect(screen.queryByText(en('common.loading'))).toBeNull());
    fireEvent.click(screen.getByText(en('cvBriefing.tabPdf')));
    const frame = (await screen.findByTitle(en('cvBriefing.pdfTitle'))) as HTMLIFrameElement;
    expect(frame.getAttribute('src')).toBe('https://files/x.pdf#search=Go');
  });

  it('no parsed data -> noParsed; missing urls -> pdf tab disabled; failures degrade silently', async () => {
    client.apiFetch.mockResolvedValue(bad());
    mount();
    expect(await screen.findByText(en('cvBriefing.noParsed'))).toBeTruthy();
    expect((screen.getByText(en('cvBriefing.tabPdf')).closest('button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the error message when the request throws', async () => {
    client.apiFetch.mockRejectedValue(new Error('offline'));
    mount();
    expect(await screen.findByText('offline')).toBeTruthy();
  });
});
