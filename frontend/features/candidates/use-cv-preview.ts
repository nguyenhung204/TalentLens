'use client';

import { useEffect, useState } from 'react';
import type { CvStructuredPreview } from '@/types/cv';
import { useI18n } from '@/lib/i18n';
import { requestCvPreview } from './cv-preview-api';

/** Loads the parsed CV + signed PDF url for the side preview panel. */
export function useCvPreview(fileId: string) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<CvStructuredPreview | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [filename, setFilename] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const request = await requestCvPreview(fileId);

        const doc = await request.readDocument();
        if (doc && !cancelled) {
          setFilename(doc.filename);
          if (doc.preview) setPreview(doc.preview);
        }

        const url = await request.readDownloadUrl();
        if (url && !cancelled) setPdfUrl(url);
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

  return { preview, pdfUrl, filename, loading, error };
}
