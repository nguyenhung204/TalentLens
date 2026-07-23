'use client';

import Link from 'next/link';
import { useI18n } from '@/lib/i18n';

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
export function CvProfileDetail({ preview }: { preview: CvStructuredPreview | null }) {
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
        <PreviewBlock title="Tóm tắt">
          {summary.map((s, i) => (
            <p key={i} className="mt-1.5 whitespace-pre-wrap break-words text-foreground">
              {s}
            </p>
          ))}
        </PreviewBlock>
      )}
      {skills.length > 0 && (
        <PreviewBlock title={`Kỹ năng (${skills.length})`}>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {skills.map((skill) => (
              <span
                key={skill}
                className="max-w-full break-words rounded-full border border-border bg-surface-raised px-2.5 py-0.5 text-xs text-foreground"
              >
                {skill}
              </span>
            ))}
          </div>
        </PreviewBlock>
      )}
      {experience.length > 0 && (
        <PreviewBlock title={`Kinh nghiệm (${experience.length})`}>
          <ul className="mt-2 list-disc space-y-2 pl-5 text-foreground">
            {experience.map((item, i) => (
              <li key={i} className="whitespace-pre-wrap break-words">
                {item}
              </li>
            ))}
          </ul>
        </PreviewBlock>
      )}
      {education.length > 0 && (
        <PreviewBlock title="Học vấn">
          <ul className="mt-2 list-disc space-y-2 pl-5 text-foreground">
            {education.map((item, i) => (
              <li key={i} className="whitespace-pre-wrap break-words">
                {item}
              </li>
            ))}
          </ul>
        </PreviewBlock>
      )}
      {projects.length > 0 && (
        <PreviewBlock title={`Dự án (${projects.length})`}>
          <ul className="mt-2 list-disc space-y-2 pl-5 text-foreground">
            {projects.map((item, i) => (
              <li key={i} className="whitespace-pre-wrap break-words">
                {item}
              </li>
            ))}
          </ul>
        </PreviewBlock>
      )}
    </div>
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
