'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useCvStore, type UploadProgress } from '@/stores/cv-store';
import { useCvAnalysisStore } from '@/stores/cv-analysis-store';
import { validateFileSize, validateFileType } from '@/lib/validators';
import { useI18n } from '@/lib/i18n';
import { CvListItem } from '@/components/cv-list-item';
import {
  UploadSimple,
  CheckCircle,
  XCircle,
  Spinner,
} from '@phosphor-icons/react';

function UploadProgressIndicator({
  progress,
  error,
  t,
}: {
  progress: UploadProgress;
  error: string | null;
  t: (key: string) => string;
}) {
  if (progress === 'error') {
    return (
      <div className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400" role="alert">
        <XCircle size={16} weight="fill" />
        <span>{error || t('common.error')}</span>
      </div>
    );
  }

  const stageLabels: Record<string, string> = {
    'requesting-url': 'Requesting upload URL...',
    uploading: 'Uploading file...',
    confirming: 'Confirming upload...',
  };

  return (
    <div className="flex items-center gap-2 rounded-md border border-accent/20 bg-accent/5 px-3 py-2 text-sm text-accent">
      <Spinner size={16} className="animate-spin" />
      <span>{stageLabels[progress] || t('cv.uploading')}</span>
    </div>
  );
}

export default function CvPage() {
  const { t } = useI18n();
  const router = useRouter();
  const { documents, isLoading, uploadProgress, error, fetchDocuments, uploadCv } = useCvStore();
  const { triggerAnalysis } = useCvAnalysisStore();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const handleAnalyze = useCallback(async (fileId: string) => {
    await triggerAnalysis(fileId);
    // Navigate to streaming analysis page — SSE handles the progress
    router.push(`/cv/${fileId}/analysis`);
  }, [triggerAnalysis, router]);

  useEffect(() => {
    fetchDocuments();
  }, [fetchDocuments]);

  // Poll for status changes when any document is pending/processing
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hasPending = documents.some(
    (d) => d.processing_status === 'pending' || d.processing_status === 'processing'
  );

  useEffect(() => {
    if (hasPending) {
      pollRef.current = setInterval(() => fetchDocuments(), 4000);
    } else if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [hasPending, fetchDocuments]);

  const handleFileValidation = useCallback((file: File): boolean => {
    setValidationError(null);

    const typeError = validateFileType(file.name, ['.pdf']);
    if (typeError) { setValidationError(typeError); return false; }

    const sizeError = validateFileSize(file.size, 10);
    if (sizeError) { setValidationError(sizeError); return false; }

    return true;
  }, []);

  const handleFileSelect = useCallback(
    (file: File) => {
      if (handleFileValidation(file)) uploadCv(file);
    },
    [handleFileValidation, uploadCv]
  );

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleFileSelect(file);
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleFileSelect(file);
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <h1 className="text-lg font-semibold text-foreground">{t('cv.title')}</h1>

      {/* Upload area */}
      <div className="space-y-3">
        <div
          role="button"
          tabIndex={0}
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInputRef.current?.click(); }
          }}
          onDrop={handleDrop}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={(e) => { e.preventDefault(); setDragOver(false); }}
          className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-8 transition-colors ${
            dragOver
              ? 'border-accent bg-accent/5'
              : 'border-border hover:border-accent/50 hover:bg-accent/[0.02]'
          }`}
          aria-label={t('cv.upload')}
        >
          <UploadSimple size={32} className="mb-2 text-muted" />
          <p className="text-sm text-foreground/80">{t('cv.dragDrop')}</p>
          <p className="mt-1 text-xs text-muted">{t('cv.maxSize')}</p>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,application/pdf"
            className="hidden"
            onChange={handleInputChange}
            aria-hidden="true"
          />
        </div>

        {validationError && (
          <p className="text-sm text-red-500" role="alert">{validationError}</p>
        )}

        {uploadProgress !== 'idle' && uploadProgress !== 'done' && (
          <UploadProgressIndicator progress={uploadProgress} error={error} t={t} />
        )}

        {uploadProgress === 'done' && (
          <div className="flex items-center gap-2 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700 dark:border-green-500/30 dark:bg-green-500/10 dark:text-green-400">
            <CheckCircle size={16} weight="fill" />
            <span>Upload complete — processing will begin shortly</span>
          </div>
        )}
      </div>

      {/* CV list */}
      <div>
        {isLoading ? (
          <div className="flex items-center justify-center py-12">
            <Spinner size={28} className="animate-spin text-accent" />
          </div>
        ) : documents.length === 0 ? (
          <div className="rounded-lg border border-border bg-surface p-10 text-center">
            <p className="text-sm text-muted">No CVs uploaded yet</p>
          </div>
        ) : (
          <ul className="space-y-2" role="list">
            {documents.map((doc) => (
              <CvListItem key={doc.id} document={doc} onAnalyze={handleAnalyze} t={t} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
