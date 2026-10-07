import { describe, expect, it } from 'vitest';
import {
  formatMailBodyHtml,
  normalizeBreaks,
  renderFullMailHtml,
  stripDuplicateInterviewPrompt,
} from '@/lib/mail-render';

describe('mail-render utilities', () => {
  describe('stripDuplicateInterviewPrompt', () => {
    it('removes Vietnamese interview link prompts and raw url placeholder', () => {
      const input =
        'Chào Alex,\n\nTalentLens trân trọng mời bạn tham gia phỏng vấn.\n\nNhấn vào link bên dưới để bắt đầu phỏng vấn:\n{{interview_url}}\n\nTrân trọng,\nSam';
      const output = stripDuplicateInterviewPrompt(input);
      expect(output).not.toContain('Nhấn vào link');
      expect(output).not.toContain('{{interview_url}}');
      expect(output).toContain('Chào Alex,');
      expect(output).toContain('TalentLens trân trọng mời bạn tham gia phỏng vấn.');
      expect(output).toContain('Trân trọng,\nSam');
    });

    it('removes English interview link prompts and raw url placeholder', () => {
      const input =
        'Hello Alex,\n\nPlease click the button below to start your interview:\n{{interview_url}}\n\nBest regards,\nSam';
      const output = stripDuplicateInterviewPrompt(input);
      expect(output).not.toContain('Please click');
      expect(output).not.toContain('{{interview_url}}');
      expect(output).toContain('Hello Alex,');
      expect(output).toContain('Best regards,\nSam');
    });

    it('removes standalone URLs without corrupting surrounding text', () => {
      const input =
        'Hello Alex,\n\nhttps://app.talentlens.ai/i/abc123token\n\nThank you';
      const output = stripDuplicateInterviewPrompt(input);
      expect(output).not.toContain('https://');
      expect(output).toContain('Hello Alex,');
      expect(output).toContain('Thank you');
    });
  });

  describe('formatMailBodyHtml', () => {
    it('wraps paragraphs in centered styles', () => {
      const html = formatMailBodyHtml('Line 1\n\nLine 2');
      expect(html).toContain('text-align: center');
      expect(html).toContain('Line 1');
      expect(html).toContain('Line 2');
    });
  });

  describe('renderFullMailHtml', () => {
    it('deduplicates interview link when design template already has CTA button', () => {
      const designWithButton =
        '<main><div class="content">{{content_body}}</div><p><a href="{{interview_url}}">Bắt đầu phỏng vấn</a></p></main>';
      const bodyWithPrompt =
        'Chào Alex,\n\nNhấn vào link bên dưới để bắt đầu phỏng vấn:\n{{interview_url}}\n\nTrân trọng.';

      const result = renderFullMailHtml(designWithButton, bodyWithPrompt);

      // Template's CTA button exists
      expect(result).toContain('<a href="#"');
      expect(result).toContain('Bắt đầu phỏng vấn</a>');

      // Redundant link prompt is removed from body
      expect(result).not.toContain('Nhấn vào link bên dưới');
      // No raw placeholder remaining
      expect(result).not.toContain('{{interview_url}}');
      // Text is centered
      expect(result).toContain('text-align: center');
    });

    it('renders a button when design template does NOT have a CTA button', () => {
      const designWithoutButton =
        '<main><div class="content">{{content_body}}</div></main>';
      const body =
        'Chào Alex,\n\n{{organization_name}} mời bạn phỏng vấn.\n\n{{interview_url}}\n\nTrân trọng.';

      const result = renderFullMailHtml(designWithoutButton, body);

      // Should render as a button table, NOT raw text
      expect(result).toContain('role="presentation"');
      expect(result).toContain('Tham gia phỏng vấn');
      expect(result).toContain('background: #0d9488');
      expect(result).not.toContain('{{interview_url}}');
      expect(result).toContain('text-align: center');
    });

    it('renders full clean email with button when no designHtml is provided', () => {
      const body =
        'Chào Alex,\n\nBạn được mời phỏng vấn.\n\nTrân trọng.';

      const result = renderFullMailHtml(null, body);

      expect(result).toContain('<!doctype html>');
      expect(result).toContain('Tham gia phỏng vấn');
      expect(result).toContain('text-align:center');
    });
  });
});
