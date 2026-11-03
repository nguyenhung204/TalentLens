'use client';

import { useI18n } from '@/lib/i18n';

const consentCardClass = (checked: boolean, disabled = false) =>
  `flex cursor-pointer items-start gap-3 rounded-lg border p-4 transition-colors ${
    checked
      ? 'border-accent bg-accent-subtle/40'
      : 'border-border bg-surface hover:border-accent/40'
  } ${disabled ? 'cursor-default opacity-80' : ''}`;

interface ConsentValues {
  consentMic: boolean;
  consentCamera: boolean;
  consentScreen: boolean;
  consentLlm: boolean;
}

interface ConsentSetters {
  setConsentMic: (v: boolean) => void;
  setConsentCamera: (v: boolean) => void;
  setConsentScreen: (v: boolean) => void;
  setConsentLlm: (v: boolean) => void;
}

/** Panel 2: the four required consent checkboxes + submit. */
export function InviteConsentPanel({
  values,
  setters,
  busy,
  consentComplete,
  onSubmit,
}: {
  values: ConsentValues;
  setters: ConsentSetters;
  busy: boolean;
  consentComplete: boolean;
  onSubmit: (e: React.FormEvent) => void;
}) {
  const { t } = useI18n();
  const items: {
    key: string;
    checked: boolean;
    onChange: (v: boolean) => void;
    label: string;
    hint: string;
  }[] = [
    {
      key: 'mic',
      checked: values.consentMic,
      onChange: setters.setConsentMic,
      label: t('invite.consentMic'),
      hint: t('invite.consentMicHint'),
    },
    {
      key: 'camera',
      checked: values.consentCamera,
      onChange: setters.setConsentCamera,
      label: t('invite.consentCamera'),
      hint: t('invite.consentCameraHint'),
    },
    {
      key: 'screen',
      checked: values.consentScreen,
      onChange: setters.setConsentScreen,
      label: t('invite.consentScreen'),
      hint: t('invite.consentScreenHint'),
    },
    {
      key: 'llm',
      checked: values.consentLlm,
      onChange: setters.setConsentLlm,
      label: t('invite.consentAi'),
      hint: t('invite.consentAiHint'),
    },
  ];

  return (
    <section className="w-full shrink-0 p-8">
      <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <h2 className="text-sm font-medium text-foreground">
            {t('invite.consent')}
          </h2>
          <p className="mt-1 text-xs text-muted">{t('invite.consentIntro')}</p>
        </div>

        <div className="grid gap-2.5">
          {items.map((item) => (
            <label key={item.key} className={consentCardClass(item.checked)}>
              <input
                type="checkbox"
                checked={item.checked}
                onChange={(e) => item.onChange(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
              />
              <span className="text-sm text-foreground">
                {item.label}{' '}
                <span className="rounded-full bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
                  {t('invite.required')}
                </span>
                <span className="mt-0.5 block text-xs text-muted">
                  {item.hint}
                </span>
              </span>
            </label>
          ))}
        </div>

        <button
          type="submit"
          disabled={busy || !consentComplete}
          className="w-full rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
        >
          {busy ? t('common.loading') : t('invite.consentAgree')}
        </button>
      </form>
    </section>
  );
}
