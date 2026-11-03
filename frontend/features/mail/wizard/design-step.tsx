'use client';

import { useRef } from 'react';
import { ArrowRight, MagicWand } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DesignCard, QuotaBadge } from './wizard-parts';
import type { MailWizard } from './use-mail-wizard';

/** AI design creator: collapsed by default, expands to name + prompt form. */
function AiDesignCreator({ w }: { w: MailWizard }) {
  const { t, aiQuota, busyAction } = w;
  const exhausted = aiQuota !== null && aiQuota.design.remaining <= 0;

  if (!w.aiDesignOpen) {
    return (
      <button
        type="button"
        onClick={() => w.setAiDesignOpen(true)}
        className="flex w-full items-center justify-between rounded-xl border border-dashed border-border px-5 py-4 text-left text-[13px] text-muted transition hover:border-accent hover:text-foreground"
      >
        <div className="flex items-center gap-3">
          <MagicWand size={16} className="shrink-0 text-accent" />
          <span>
            <span className="font-medium text-foreground">{t('mail.wizard.createWithAi')}</span>
            <span className="ml-2">{t('mail.wizard.designAiHint')}</span>
          </span>
        </div>
        {aiQuota && (
          <QuotaBadge
            quota={aiQuota.design}
            baseClass="shrink-0 rounded-full px-2.5 py-0.5"
          />
        )}
      </button>
    );
  }

  return (
    <div className="rounded-xl border border-border p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <p className="font-medium">{t('mail.wizard.createWithAi')}</p>
          {aiQuota && (
            <QuotaBadge quota={aiQuota.design} baseClass="rounded-full px-2 py-0.5" />
          )}
        </div>
        <button
          type="button"
          onClick={() => w.setAiDesignOpen(false)}
          className="text-[18px] leading-none text-muted hover:text-foreground"
          aria-label="Close"
        >
          ×
        </button>
      </div>
      <p className="mt-1 text-[13px] text-muted">{t('mail.wizard.designAiHint')}</p>
      {aiQuota && aiQuota.design.remaining <= 0 && (
        <div className="mt-3 rounded-lg border border-warning/30 bg-warning/10 p-3 text-[12px] text-warning">
          {t('mail.wizard.aiDesignLimitWarning', { limit: aiQuota.design.limit })}
        </div>
      )}
      <div className="mt-3 grid gap-3">
        <input
          className="field-control"
          value={w.designName}
          onChange={(e) => w.setDesignName(e.target.value)}
          placeholder={t('mail.wizard.designName')}
          disabled={exhausted}
        />
        <textarea
          className="field-control min-h-28 resize-none overflow-hidden"
          value={w.designPrompt}
          onChange={(e) => w.setDesignPrompt(e.target.value)}
          placeholder={t('mail.wizard.designPrompt')}
          disabled={exhausted}
        />
      </div>
      <Button
        className="mt-3"
        size="sm"
        variant="secondary"
        loading={busyAction === 'ai-design'}
        disabled={
          busyAction !== null ||
          !w.designPrompt.trim() ||
          !w.designName.trim() ||
          exhausted
        }
        onClick={() => void w.createAiDesign()}
      >
        <MagicWand size={15} /> {t('mail.wizard.useAi')}
      </Button>
    </div>
  );
}

/** Step 0: choose a system / custom / AI-generated design. */
export function DesignStep({ w }: { w: MailWizard }) {
  const { t, library, choice, language, chooseDesign } = w;
  // Ref for scrolling to the newly created AI design card
  const newDesignRef = useRef<HTMLDivElement>(null);

  return (
    <Card className="space-y-6">
      <div>
        <h2 className="text-[18px] font-semibold">{t('mail.wizard.chooseDesign')}</h2>
        <p className="mt-1 text-[13px] text-muted">{t('mail.wizard.systemTemplates')}</p>
      </div>
      {w.cameFromCampaign && (
        <div className="rounded-lg border border-accent/30 bg-accent-subtle px-4 py-3 text-[13px] text-foreground">
          {t('mail.invitation.noTemplate')}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        {library.system_templates.map((item) => (
          <DesignCard
            key={item.id}
            name={item.name}
            html={item.design_html}
            content={item.content_snapshot}
            selected={choice?.systemTemplateId === item.id}
            next={{
              html: item.design_html,
              systemTemplateId: item.id,
              designVersionId: item.design_version_id,
            }}
            language={language}
            onChoose={chooseDesign}
          />
        ))}
      </div>

      {w.standaloneDesigns.length > 0 && (
        <>
          <p className="text-[13px] font-medium">{t('mail.wizard.systemDesigns')}</p>
          <div className="grid gap-4 md:grid-cols-3">
            {w.standaloneDesigns.map((item) => (
              <DesignCard
                key={item.id}
                name={item.design_name}
                html={item.html}
                selected={choice?.designVersionId === item.id}
                next={{ html: item.html, designVersionId: item.id }}
                language={language}
                onChoose={chooseDesign}
              />
            ))}
          </div>
        </>
      )}

      <div>
        <p className="text-[13px] font-medium">{t('mail.wizard.customTemplates')}</p>
        <div className="mt-3 grid gap-4 md:grid-cols-3">
          {library.custom_templates.map((item) => (
            <DesignCard
              key={item.id}
              name={item.name}
              html={item.design_html_snapshot}
              content={item.content_snapshot}
              selected={choice?.customTemplateId === item.id}
              next={{ html: item.design_html_snapshot, customTemplateId: item.id }}
              language={language}
              onChoose={chooseDesign}
            />
          ))}
        </div>
      </div>

      {/* Organization (AI-generated) designs — shown after they are created */}
      {library.organization_designs.length > 0 && (
        <div ref={newDesignRef}>
          <p className="text-[13px] font-medium">{t('mail.wizard.myDesigns')}</p>
          <div className="mt-3 grid gap-4 md:grid-cols-3">
            {library.organization_designs.map((item) => (
              <DesignCard
                key={item.id}
                name={item.name}
                html={item.html}
                selected={choice?.organizationDesignId === item.id}
                next={{ html: item.html, organizationDesignId: item.id }}
                language={language}
                onChoose={chooseDesign}
              />
            ))}
          </div>
        </div>
      )}

      <div>
        <AiDesignCreator w={w} />
      </div>

      <div className="flex justify-end">
        <Button disabled={!choice} onClick={() => w.setStep(1)}>
          {t('mail.wizard.continue')} <ArrowRight size={16} />
        </Button>
      </div>
    </Card>
  );
}
