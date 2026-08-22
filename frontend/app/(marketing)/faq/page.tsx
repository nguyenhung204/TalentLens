import type { Metadata } from 'next';
import { FaqAccordion } from '@/components/marketing/faq-accordion';
import { CtaBand } from '@/components/marketing/cta-band';
import { Section, Container } from '@/components/marketing/container';
import { JsonLd } from '@/components/marketing/json-ld';
import { breadcrumbJsonLd, faqPageJsonLd, type FaqEntry } from '@/lib/json-ld';
import { SITE_URL } from '@/lib/site-config';

export const metadata: Metadata = {
  title: 'FAQ',
  description:
    'Answers about how TalentLens AI interviews work, CV screening accuracy, data retention, proctoring, and supported languages.',
  alternates: { canonical: `${SITE_URL}/faq` },
  openGraph: {
    title: 'TalentLens FAQ',
    description: 'Answers about AI interviews, CV screening, data retention, and proctoring.',
    url: `${SITE_URL}/faq`,
    type: 'website',
  },
};

const FAQ_ITEMS: FaqEntry[] = [
  {
    question: 'How does the AI interview actually work?',
    answer:
      'The system generates a question set from the job description, then a voice-based AI interviewer asks each question in turn. The candidate answers out loud, the answer is transcribed live, and it is scored against what a strong answer should cover, not matched against a fixed keyword list.',
  },
  {
    question: 'Can candidates re-record an answer?',
    answer:
      'No. Once an answer is given, the interview moves to the next question, the same way a live interview would. Candidates are told this before the interview starts, during the device-check step.',
  },
  {
    question: 'How accurate is the CV screening?',
    answer:
      'CV screening reads the CV in context and compares it to the job description to find matched skills, thin evidence, and missing must-haves. It is designed as decision support for HR, not an automatic reject, and every flagged gap links back to the specific CV text it came from.',
  },
  {
    question: 'What gets recorded during an interview?',
    answer:
      'Microphone audio and camera video are recorded for the interview itself. Screen recording is required for proctoring. Candidates see exactly what will be recorded and must consent before anything starts.',
  },
  {
    question: 'How long is interview data kept?',
    answer:
      'Recordings and transcripts are retained for a limited period after the interview completes and then deleted. Check your organization\u2019s current retention setting in Organization settings for the exact number of days configured for your workspace.',
  },
  {
    question: 'Which languages are supported?',
    answer:
      'Interviews run in English or Vietnamese, set per campaign by the hiring team. The AI interviewer, question bank, and candidate-facing invite pages all follow that same language choice.',
  },
  {
    question: 'Does TalentLens make the hiring decision?',
    answer:
      'No. Scores, coverage matrices, and CV-fit assessments are evidence for the hiring team to review. Every report is built to be checked against the transcript or CV, not accepted as a final verdict.',
  },
  {
    question: 'What happens if a candidate loses connection mid-interview?',
    answer:
      'The system detects the interruption and pauses the session rather than counting it as an ended interview. Depending on your organization\u2019s settings, candidates get a limited number of attempts to resume before the session is closed.',
  },
];

export default function FaqPage() {
  return (
    <>
      <JsonLd
        data={breadcrumbJsonLd([
          { name: 'Home', path: '/' },
          { name: 'FAQ', path: '/faq' },
        ])}
      />
      <JsonLd data={faqPageJsonLd(FAQ_ITEMS)} />

      <Section className="pt-16 pb-8 sm:pt-20">
        <Container className="max-w-3xl">
          <h1 className="text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
            Frequently asked questions
          </h1>
          <p className="mt-5 text-base leading-relaxed text-muted">
            If your question isn&rsquo;t answered here, reach out after creating an account and our team will follow up.
          </p>
        </Container>
      </Section>

      <Section className="border-t border-border">
        <Container className="max-w-3xl">
          <FaqAccordion items={FAQ_ITEMS} />
        </Container>
      </Section>

      <Section className="border-t border-border">
        <CtaBand
          title="Still have questions?"
          description="Create an account and reach your onboarding contact directly."
          ctaLabel="Get started"
          ctaHref="/register"
        />
      </Section>
    </>
  );
}
