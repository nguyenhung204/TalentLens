export type DesignChoice = {
  html: string;
  designVersionId?: string;
  organizationDesignId?: string;
  customTemplateId?: string;
  systemTemplateId?: string;
};

export type AiContentAction =
  | 'generate'
  | 'rewrite'
  | 'shorten'
  | 'expand'
  | 'professional'
  | 'friendly'
  | 'improve_cta';

export type BusyAction =
  | AiContentAction
  | 'ai-design'
  | 'save-template'
  | 'attach'
  | null;

export type WizardLanguage = 'en' | 'vi';
