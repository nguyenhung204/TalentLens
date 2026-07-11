"use client";

import { useEffect, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { Briefcase, FileArrowUp, SpinnerGap, FilePdf, Trash, Translate } from "@phosphor-icons/react";
import { getJobDescriptions, createSession, apiFetch } from "@/lib/api-client";
import type { JobDescription } from "@/types/api";
import { useInterviewSessionStore } from "@/stores/interview-session-store";

interface CvDocument {
  id: string;
  minio_path: string;
  file_size: number;
  processing_status: string;
  created_at: string;
}

interface SessionSetupFormProps {
  preselectedCvId?: string;
  preselectedJdId?: string;
}

export function SessionSetupForm({ preselectedCvId, preselectedJdId }: SessionSetupFormProps = {}) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const phase = useInterviewSessionStore((s) => s.phase);

  const [jobDescriptions, setJobDescriptions] = useState<JobDescription[]>([]);
  const [selectedJdId, setSelectedJdId] = useState(preselectedJdId || "");
  const [selectedCvId, setSelectedCvId] = useState(preselectedCvId || "");
  const [languagePreference, setLanguagePreference] = useState<'en' | 'vi'>('en');
  const [isLoading, setIsLoading] = useState(false);
  const [isFetchingJDs, setIsFetchingJDs] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [existingCvs, setExistingCvs] = useState<CvDocument[]>([]);
  const [isUploadingCv, setIsUploadingCv] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function fetchData() {
      try {
        const [jds, cvResponse] = await Promise.all([
          getJobDescriptions(),
          apiFetch('/cv'),
        ]);
        if (!cancelled) {
          setJobDescriptions(jds);
          if (cvResponse.ok) {
            const cvs = await cvResponse.json();
            setExistingCvs(cvs);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load data");
        }
      } finally {
        if (!cancelled) setIsFetchingJDs(false);
      }
    }

    fetchData();
    return () => { cancelled = true; };
  }, []);

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.type !== 'application/pdf') {
      setError('Only PDF files are accepted');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('File size must be less than 10MB');
      return;
    }

    setIsUploadingCv(true);
    setError(null);

    try {
      const urlResponse = await apiFetch('/cv/upload-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, file_size: file.size }),
      });

      if (!urlResponse.ok) {
        const body = await urlResponse.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to get upload URL');
      }

      const { upload_url, file_id } = await urlResponse.json();

      const uploadResponse = await fetch(upload_url, {
        method: 'PUT',
        body: file,
        headers: { 'Content-Type': 'application/pdf' },
      });

      if (!uploadResponse.ok) throw new Error('Failed to upload file to storage');

      const confirmResponse = await apiFetch('/cv/confirm-upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_id, file_size: file.size, original_filename: file.name }),
      });

      if (!confirmResponse.ok) {
        const body = await confirmResponse.json().catch(() => ({}));
        throw new Error(body.message || 'Failed to confirm upload');
      }

      const cvDoc = await confirmResponse.json();
      setSelectedCvId(cvDoc.id);
      setUploadedFileName(file.name);
      setExistingCvs((prev) => [cvDoc, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setIsUploadingCv(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedJdId || isLoading) return;

    setIsLoading(true);
    setError(null);

    try {
      const response = await createSession({
        job_description_id: selectedJdId,
        cv_document_id: selectedCvId || undefined,
        language_preference: languagePreference,
      });
      router.push(`/interview/${response.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "An unexpected error occurred");
      setIsLoading(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-lg border border-border bg-surface p-6 space-y-5"
      aria-labelledby="setup-form-heading"
    >
      <h2 id="setup-form-heading" className="sr-only">Interview Session Setup</h2>

      {/* Job Description */}
      <div className="space-y-1.5">
        <label htmlFor="jd-select" className="block text-[13px] font-medium text-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Briefcase size={14} weight="duotone" aria-hidden="true" />
            Job Description
          </span>
        </label>
        <select
          id="jd-select"
          value={selectedJdId}
          onChange={(e) => setSelectedJdId(e.target.value)}
          disabled={isFetchingJDs || isLoading}
          required
          aria-required="true"
          aria-describedby="jd-description"
          className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground
            focus:outline-none focus:ring-2 focus:ring-accent/40 focus:border-accent
            disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          <option value="">
            {isFetchingJDs ? "Loading..." : "Select a job description"}
          </option>
          {jobDescriptions.map((jd) => (
            <option key={jd.id} value={jd.id}>{jd.title}</option>
          ))}
        </select>
        <p id="jd-description" className="text-xs text-muted">
          Choose the role you want to practice interviewing for.
        </p>
      </div>

      {/* CV Upload */}
      <div className="space-y-1.5">
        <label className="block text-[13px] font-medium text-foreground">
          <span className="inline-flex items-center gap-1.5">
            <FileArrowUp size={14} weight="duotone" aria-hidden="true" />
            CV / Resume
            <span className="text-muted font-normal">(optional)</span>
          </span>
        </label>

        {selectedCvId ? (
          <div className="flex items-center gap-2 rounded-md border border-accent/20 bg-accent/5 px-3 py-2">
            <FilePdf size={18} className="text-accent" weight="duotone" />
            <span className="flex-1 text-sm text-foreground truncate">
              {uploadedFileName || `CV ${selectedCvId.slice(0, 8)}...`}
            </span>
            <button
              type="button"
              onClick={() => { setSelectedCvId(''); setUploadedFileName(null); }}
              className="text-muted hover:text-red-500 transition-colors"
              aria-label="Remove selected CV"
            >
              <Trash size={14} />
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            <div
              className="relative flex items-center justify-center rounded-md border-2 border-dashed border-border
                hover:border-accent/40 transition-colors cursor-pointer py-5 px-4"
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click(); }}
              aria-label="Upload CV PDF file"
            >
              {isUploadingCv ? (
                <div className="flex items-center gap-2 text-sm text-muted">
                  <SpinnerGap size={16} className="animate-spin" />
                  Uploading...
                </div>
              ) : (
                <div className="flex flex-col items-center gap-0.5 text-center">
                  <FileArrowUp size={20} className="text-muted" />
                  <span className="text-sm text-muted">Click to upload PDF</span>
                  <span className="text-xs text-muted/60">Max 10MB</span>
                </div>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,application/pdf"
                onChange={handleFileUpload}
                disabled={isUploadingCv || isLoading}
                className="hidden"
                aria-hidden="true"
              />
            </div>

            {existingCvs.length > 0 && (
              <div>
                <p className="text-xs text-muted mb-1">Or select a previously uploaded CV:</p>
                <select
                  value={selectedCvId}
                  onChange={(e) => setSelectedCvId(e.target.value)}
                  disabled={isLoading}
                  className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground
                    focus:outline-none focus:ring-2 focus:ring-accent/40 focus:border-accent
                    disabled:opacity-50 transition-colors"
                >
                  <option value="">No CV selected</option>
                  {existingCvs.map((cv) => (
                    <option key={cv.id} value={cv.id}>
                      {cv.minio_path.split('/').pop()} — {(cv.file_size / 1024).toFixed(0)}KB
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}

        <p className="text-xs text-muted">
          Upload your CV for a more personalized interview experience.
        </p>
      </div>

      {/* Language Preference */}
      <fieldset className="space-y-1.5" disabled={phase !== 'setup' || isLoading}>
        <legend className="block text-[13px] font-medium text-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Translate size={14} weight="duotone" aria-hidden="true" />
            Interview Language
          </span>
        </legend>
        <div className="flex gap-3" role="radiogroup" aria-label="Interview language preference">
          {(['en', 'vi'] as const).map((lang) => (
            <label
              key={lang}
              className={`flex items-center gap-2 rounded-md border px-3 py-2 cursor-pointer transition-colors text-sm
                ${languagePreference === lang
                  ? 'border-accent bg-accent/5 text-foreground'
                  : 'border-border bg-surface text-muted hover:border-foreground/20'}
                ${(phase !== 'setup' || isLoading) ? 'opacity-50 cursor-not-allowed' : ''}`}
            >
              <input
                type="radio"
                name="language_preference"
                value={lang}
                checked={languagePreference === lang}
                onChange={() => setLanguagePreference(lang)}
                disabled={phase !== 'setup' || isLoading}
                className="sr-only"
              />
              <span className="font-medium">{lang === 'en' ? 'English' : 'Vietnamese'}</span>
            </label>
          ))}
        </div>
        <p className="text-xs text-muted">
          Choose the language for AI-generated questions and feedback.
        </p>
      </fieldset>

      {/* Error */}
      {error && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400"
        >
          {error}
        </div>
      )}

      {/* Submit */}
      <button
        type="submit"
        disabled={!selectedJdId || isLoading}
        aria-disabled={!selectedJdId || isLoading}
        className="w-full flex items-center justify-center gap-2 rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-white
          hover:bg-accent-hover focus:outline-none focus:ring-2 focus:ring-accent/40 focus:ring-offset-2 focus:ring-offset-background
          disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        {isLoading ? (
          <>
            <SpinnerGap size={16} className="animate-spin" aria-hidden="true" />
            Creating Session...
          </>
        ) : (
          "Start Interview"
        )}
      </button>
    </form>
  );
}
