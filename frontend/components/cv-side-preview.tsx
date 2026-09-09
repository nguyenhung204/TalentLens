'use client';

import { useEffect, useRef, useState } from 'react';
import { FileText, FilePdf, Spinner } from '@phosphor-icons/react';
import { apiFetch } from '@/lib/api-client';
import { CvProfileDetail } from '@/components/cv-profile-preview';
import type { CvStructuredPreview } from '@/types/cv';
import { useI18n } from '@/lib/i18n';

type PreviewTab = 'parsed' | 'pdf';

interface CvSidePreviewProps {
  fileId: string;
  /** Matched skill names to highlight in parsed CV. */
  highlightTerms?: string[];
  /** Skill currently focused from the briefing panel. */
  activeTerm?: string | null;
  /** Evidence quote for the focused skill — preferred scroll/highlight target. */
  activeEvidence?: string | null;
}

/**
 * Sticky CV panel: parsed sections + optional PDF for HR to map evidence.
 */
export function CvSidePreview({
  fileId,
  highlightTerms = [],
  activeTerm = null,
  activeEvidence = null,
}: CvSidePreviewProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<PreviewTab>('parsed');
  const [preview, setPreview] = useState<CvStructuredPreview | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [filename, setFilename] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const [docRes, urlRes] = await Promise.all([
          apiFetch(`/cv/${fileId}`),
          apiFetch(`/files/${fileId}/download-url`),
        ]);

        if (docRes.ok) {
          const doc = await docRes.json();
          if (!cancelled) {
            setFilename(doc.original_filename ?? null);
            const structured = doc.structured_data;
            if (structured && typeof structured === 'object') {
              setPreview({
                summary: asStringList(structured.summary),
                skills: asStringList(structured.skills),
                experience: asStringList(structured.experience),
                education: asStringList(structured.education),
                projects: asStringList(structured.projects),
                contact_info: asStringList(structured.contact_info),
              });
            }
          }
        }

        if (urlRes.ok) {
          const body = await urlRes.json();
          if (!cancelled && body.download_url) {
            setPdfUrl(body.download_url as string);
          }
        }
      } catch (e) {
        if (!cancelled) {
          setError(
            e instanceof Error ? e.message : t('cvBriefing.cvLoadFailed'),
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [fileId, t]);

  // When HR focuses a skill/evidence, jump to parsed view and scroll quote into view.
  useEffect(() => {
    if (!activeTerm && !activeEvidence) return;
    setTab('parsed');
    const timer = window.setTimeout(() => {
      const root = scrollRef.current;
      if (!root) return;
      const evidenceMark = root.querySelector(
        'mark[data-evidence-hit="true"]',
      ) as HTMLElement | null;
      const skillMark = root.querySelector('mark.ring-1') as HTMLElement | null;
      const chip = root.querySelector(
        `[data-skill-chip]`,
      ) as HTMLElement | null;
      (evidenceMark ?? skillMark ?? chip)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [activeTerm, activeEvidence]);

  const hasParsed =
    preview &&
    Boolean(
      preview.summary?.length ||
        preview.skills?.length ||
        preview.experience?.length ||
        preview.education?.length ||
        preview.projects?.length,
    );

  const pdfSearch = (activeEvidence || activeTerm || '').trim();
  const pdfSrc =
    pdfUrl && pdfSearch
      ? `${pdfUrl}#search=${encodeURIComponent(pdfSearch.slice(0, 80))}`
      : pdfUrl;

  return (
    <aside className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-surface">
      <div className="shrink-0 border-b border-border px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">
              {t('cvBriefing.cvPanel')}
            </p>
            {filename ? (
              <p className="mt-0.5 truncate text-sm font-medium text-foreground">
                {filename}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 rounded-md border border-border p-0.5">
            <button
              type="button"
              onClick={() => setTab('parsed')}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                tab === 'parsed'
                  ? 'bg-accent/10 text-accent'
                  : 'text-muted hover:text-foreground'
              }`}
            >
              <FileText size={14} />
              {t('cvBriefing.tabParsed')}
            </button>
            <button
              type="button"
              onClick={() => setTab('pdf')}
              disabled={!pdfUrl}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-40 ${
                tab === 'pdf'
                  ? 'bg-accent/10 text-accent'
                  : 'text-muted hover:text-foreground'
              }`}
            >
              <FilePdf size={14} />
              {t('cvBriefing.tabPdf')}
            </button>
          </div>
        </div>
        {highlightTerms.length > 0 ? (
          <p className="mt-2 text-[11px] text-muted">{t('cvBriefing.highlightHint')}</p>
        ) : null}
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {loading ? (
          <div className="flex items-center gap-2 p-6 text-sm text-muted">
            <Spinner size={16} className="animate-spin text-accent" />
            {t('common.loading')}
          </div>
        ) : error ? (
          <p className="p-4 text-sm text-destructive">{error}</p>
        ) : tab === 'parsed' ? (
          <div className="p-4 pb-10">
            {hasParsed ? (
              <CvProfileDetail
                preview={preview}
                highlightTerms={highlightTerms}
                activeTerm={activeTerm}
                activeEvidence={activeEvidence}
              />
            ) : (
              <p className="text-sm text-muted">{t('cvBriefing.noParsed')}</p>
            )}
          </div>
        ) : pdfSrc ? (
          <div className="flex h-full min-h-[28rem] flex-col">
            {activeTerm ? (
              <p className="shrink-0 border-b border-border bg-surface-raised px-3 py-2 text-[11px] text-muted">
                {t('cvBriefing.pdfSearchHint').replace('{term}', activeTerm)}
              </p>
            ) : null}
            <iframe
              key={pdfSrc}
              title={filename ?? t('cvBriefing.pdfTitle')}
              src={pdfSrc}
              className="min-h-0 w-full flex-1 border-0 bg-surface-raised"
            />
          </div>
        ) : (
          <p className="p-4 text-sm text-muted">{t('cvBriefing.noPdf')}</p>
        )}
      </div>
    </aside>
  );
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === 'string' ? item : String(item ?? '')))
    .filter((s) => s.trim().length > 0);
}
