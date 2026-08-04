'use client';

import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import { splitHighlightSegments } from '@/lib/cv-highlight';

export interface CvStructuredPreview {
  summary?: string[];
  skills?: string[];
  experience?: string[];
  education?: string[];
  projects?: string[];
  contact_info?: string[];
}

function hasPreviewContent(preview: CvStructuredPreview | null | undefined): boolean {
  if (!preview) return false;
  return Boolean(
    preview.summary?.length ||
      preview.skills?.length ||
      preview.experience?.length ||
      preview.education?.length ||
      preview.projects?.length,
  );
}

/**
 * Link to the full CV profile page — keeps import tables dense.
 */
export function CvProfilePreview({
  preview,
  href,
}: {
  preview: CvStructuredPreview | null;
  href: string;
}) {
  const { t } = useI18n();
  if (!hasPreviewContent(preview)) return null;

  return (
    <Link
      href={href}
      className="mt-1.5 inline-flex text-xs font-medium text-accent hover:underline"
    >
      {t('campaigns.viewProfile')}
    </Link>
  );
}

/**
 * Full structured CV profile for a dedicated detail page.
 */
export function CvProfileDetail({
  preview,
  highlightTerms = [],
  activeTerm = null,
  activeEvidence = null,
}: {
  preview: CvStructuredPreview | null;
  highlightTerms?: string[];
  activeTerm?: string | null;
  /** Verbatim CV quote from JD match — preferred scroll/highlight target. */
  activeEvidence?: string | null;
}) {
  const { t } = useI18n();
  if (!hasPreviewContent(preview) || !preview) {
    return <p className="text-sm text-muted">—</p>;
  }

  const summary = preview.summary ?? [];
  const skills = preview.skills ?? [];
  const experience = preview.experience ?? [];
  const education = preview.education ?? [];
  const projects = preview.projects ?? [];

  return (
    <div className="space-y-6 text-sm">
      {summary.length > 0 && (
        <PreviewBlock title={t('cvBriefing.section.summary')}>
          {summary.map((s, i) => (
            <p
              key={i}
              className="mt-1.5 whitespace-pre-wrap break-words text-foreground"
            >
              <HighlightedText
                text={s}
                terms={highlightTerms}
                activeTerm={activeTerm}
                activeEvidence={activeEvidence}
              />
            </p>
          ))}
        </PreviewBlock>
      )}
      {skills.length > 0 && (
        <PreviewBlock
          title={t('cvBriefing.section.skills', { count: skills.length })}
        >
          <div className="mt-2 flex flex-wrap gap-1.5">
            {skills.map((skill) => {
              const segs = splitHighlightSegments(
                skill,
                highlightTerms,
                activeTerm,
                activeEvidence,
              );
              const hit = segs.some((s) => s.hit);
              const active = segs.some((s) => s.active);
              return (
                <span
                  key={skill}
                  data-skill-chip={skill}
                  className={`max-w-full break-words rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
                    active
                      ? 'border-accent bg-accent/15 font-medium text-accent'
                      : hit
                        ? 'border-accent/30 bg-accent/8 text-foreground'
                        : 'border-border bg-surface-raised text-foreground'
                  }`}
                >
                  {skill}
                </span>
              );
            })}
          </div>
        </PreviewBlock>
      )}
      {experience.length > 0 && (
        <PreviewBlock
          title={t('cvBriefing.section.experience', {
            count: experience.length,
          })}
        >
          <ul className="mt-2 list-disc space-y-2 pl-5 text-foreground">
            {experience.map((item, i) => (
              <li key={i} className="whitespace-pre-wrap break-words">
                <HighlightedText
                  text={item}
                  terms={highlightTerms}
                  activeTerm={activeTerm}
                  activeEvidence={activeEvidence}
                />
              </li>
            ))}
          </ul>
        </PreviewBlock>
      )}
      {education.length > 0 && (
        <PreviewBlock title={t('cvBriefing.section.education')}>
          <ul className="mt-2 list-disc space-y-2 pl-5 text-foreground">
            {education.map((item, i) => (
              <li key={i} className="whitespace-pre-wrap break-words">
                <HighlightedText
                  text={item}
                  terms={highlightTerms}
                  activeTerm={activeTerm}
                  activeEvidence={activeEvidence}
                />
              </li>
            ))}
          </ul>
        </PreviewBlock>
      )}
      {projects.length > 0 && (
        <PreviewBlock
          title={t('cvBriefing.section.projects', { count: projects.length })}
        >
          <ul className="mt-2 list-disc space-y-2 pl-5 text-foreground">
            {projects.map((item, i) => (
              <li key={i} className="whitespace-pre-wrap break-words">
                <HighlightedText
                  text={item}
                  terms={highlightTerms}
                  activeTerm={activeTerm}
                  activeEvidence={activeEvidence}
                />
              </li>
            ))}
          </ul>
        </PreviewBlock>
      )}
    </div>
  );
}

function HighlightedText({
  text,
  terms,
  activeTerm,
  activeEvidence,
}: {
  text: string;
  terms: string[];
  activeTerm?: string | null;
  activeEvidence?: string | null;
}) {
  const segments = splitHighlightSegments(
    text,
    terms,
    activeTerm,
    activeEvidence,
  );
  return (
    <>
      {segments.map((seg, i) =>
        seg.hit ? (
          <mark
            key={i}
            data-evidence-hit={seg.evidence ? 'true' : undefined}
            className={`rounded px-0.5 ${
              seg.active
                ? 'bg-accent/35 text-foreground ring-1 ring-accent/40'
                : 'bg-accent/15 text-foreground'
            }`}
          >
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

function PreviewBlock({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="min-w-0">
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted">{title}</h2>
      {children}
    </section>
  );
}
