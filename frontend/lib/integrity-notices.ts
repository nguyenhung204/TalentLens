/**
 * The integrity worker stamps fixed Vietnamese notices into stored reports
 * (`review_notice`, `second_voice.disclaimer`). Old rows keep that text, so the
 * viewer's locale is applied by recognising the known strings and mapping them
 * to i18n keys. Unknown text (future wording) is shown as stored.
 */
type Translate = (key: string, params?: Record<string, string | number>) => string;

const KNOWN_NOTICES: Record<string, string> = {
  'đây là tín hiệu tham khảo cho người duyệt, không phải kết luận tự động. hãy xem bằng chứng (dòng thời gian, ảnh, đoạn ghi) trước khi quyết định.':
    'integrity.notice.review',
  'tín hiệu tham khảo cho người duyệt, không phải kết luận.': 'integrity.notice.secondVoice',
  'this is a reference signal for reviewers, not an automated conclusion. check the evidence (timeline, images, recordings) before deciding.':
    'integrity.notice.review',
  'reference signal for reviewers, not a conclusion.': 'integrity.notice.secondVoice',
};

const normalise = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

export function localizeIntegrityNotice(t: Translate, text: unknown): string | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  const key = KNOWN_NOTICES[normalise(text)];
  return key ? t(key) : text;
}
