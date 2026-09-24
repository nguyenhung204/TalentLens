import {
  evaluateTranscriptFinal,
  getStableConversationalContext,
  mergeTranscriptEvidence,
  rememberProvisionalTranscript,
  type ProvisionalTranscriptEvidence,
} from './transcript-final-gate';

describe('evaluateTranscriptFinal', () => {
  it('keeps the richest partial as provisional context without duplicating rolling windows', () => {
    const evidence = new Map<string, ProvisionalTranscriptEvidence>();
    rememberProvisionalTranscript(
      's1',
      'Tôi đang phát triển một dự án',
      evidence,
      0,
    );
    rememberProvisionalTranscript(
      's1',
      'Tôi đang phát triển một dự án thương mại điện tử',
      evidence,
      900,
    );

    expect(getStableConversationalContext('s1', evidence, false, 1600)).toEqual(
      expect.objectContaining({
        source: 'partial_fallback',
        text: 'Tôi đang phát triển một dự án thương mại điện tử',
      }),
    );
  });

  it('uses suffix-prefix token alignment for rolling windows', () => {
    expect(
      mergeTranscriptEvidence(
        'Tôi đã làm React khoảng',
        'React khoảng hai năm và TypeScript',
      ),
    ).toBe('Tôi đã làm React khoảng hai năm và TypeScript');
  });

  it('never promotes a stable partial into a rejected final answer', () => {
    const evidence = new Map<string, ProvisionalTranscriptEvidence>();
    const finalCoalesce = new Map<string, string>();
    rememberProvisionalTranscript(
      's1',
      'Tôi chọn IT vì thích xây dựng sản phẩm',
      evidence,
      0,
    );
    rememberProvisionalTranscript(
      's1',
      'Tôi chọn IT vì thích xây dựng sản phẩm',
      evidence,
      900,
    );

    const result = evaluateTranscriptFinal('s1', 'Tôi chọn IT', finalCoalesce);

    expect(result.shouldSubmit).toBe(false);
    expect(result.cleanText).toBe('');
    expect(
      getStableConversationalContext('s1', evidence, false, 1600)?.text,
    ).toBe('Tôi chọn IT vì thích xây dựng sản phẩm');
  });

  it('coalesces short punctuated finals instead of submitting', () => {
    const coalesce = new Map<string, string>();
    const first = evaluateTranscriptFinal('s1', 'I use Docker.', coalesce);
    expect(first.shouldSubmit).toBe(false);
    expect(first.reason).toBe('coalesced_short_answer');
    expect(coalesce.get('s1')).toContain('I use Docker.');
  });

  it('flushes when stacked short finals become meaty when merged', () => {
    const coalesce = new Map<string, string>();
    const first = evaluateTranscriptFinal('s1', 'I use Docker.', coalesce);
    expect(first.shouldSubmit).toBe(false);
    const second = evaluateTranscriptFinal(
      's1',
      'It works well in production today.',
      coalesce,
    );
    expect(second.shouldSubmit).toBe(true);
    expect(second.cleanText).toContain('I use Docker.');
    expect(second.cleanText).toContain('production today');
  });

  it('flushes when a meaty final arrives after coalesce', () => {
    const coalesce = new Map<string, string>();
    evaluateTranscriptFinal('s1', 'I use Docker.', coalesce);
    const second = evaluateTranscriptFinal(
      's1',
      'I have one year of experience building backend services.',
      coalesce,
    );
    expect(second.shouldSubmit).toBe(true);
    expect(second.cleanText).toContain('I use Docker.');
    expect(second.cleanText).toContain('backend services');
    expect(coalesce.has('s1')).toBe(false);
  });

  it('still submits short uppercase acronyms immediately', () => {
    const coalesce = new Map<string, string>();
    const result = evaluateTranscriptFinal('s1', 'EPR', coalesce);
    expect(result.shouldSubmit).toBe(true);
    expect(result.cleanText).toBe('EPR');
  });

  it('submits lowercase acronyms immediately', () => {
    const coalesce = new Map<string, string>();
    const result = evaluateTranscriptFinal('s1', 'sql', coalesce);
    expect(result.shouldSubmit).toBe(true);
    expect(result.cleanText).toBe('sql');
  });

  it('suppresses thank-you noise', () => {
    const coalesce = new Map<string, string>();
    const result = evaluateTranscriptFinal('s1', 'Thank you.', coalesce);
    expect(result.shouldSubmit).toBe(false);
    expect(result.reason).toBe('noise');
  });
});
