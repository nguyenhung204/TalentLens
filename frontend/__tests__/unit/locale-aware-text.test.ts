import { describe, expect, it } from 'vitest';
import en from '@/lib/i18n/en.json';
import vi from '@/lib/i18n/vi.json';
import { localizeIntegrityNotice } from '@/lib/integrity-notices';
import { settingDescription, settingLabel, settingOptionLabel } from '@/features/settings/localize';

const tFor = (cat: Record<string, string>) => (key: string) => cat[key] ?? key;
const tEn = tFor(en as Record<string, string>);
const tVi = tFor(vi as Record<string, string>);
const VI_CHARS = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i;

const keysOf = (cat: Record<string, string>) =>
  Object.keys(cat)
    .filter((k) => k.startsWith('adminSettings.item.') && k.endsWith('.label'))
    .map((k) => k.slice('adminSettings.item.'.length, -'.label'.length));

describe('admin settings catalogue', () => {
  const keys = keysOf(en as Record<string, string>);

  it('covers all 50 platform settings in both locales', () => {
    expect(keys).toHaveLength(50);
    expect(keysOf(vi as Record<string, string>).sort()).toEqual([...keys].sort());
  });

  it('has English text with no Vietnamese diacritics (except voice names)', () => {
    for (const k of keys) {
      expect(settingLabel(tEn, { key: k, label: 'x' })).not.toMatch(VI_CHARS);
      expect(settingDescription(tEn, { key: k, description: 'x' })).not.toMatch(VI_CHARS);
    }
  });

  it('keeps en and vi option keys in sync', () => {
    const opt = (c: Record<string, string>) =>
      Object.keys(c).filter((k) => k.includes('.option.') && k.startsWith('adminSettings.item.')).sort();
    expect(opt(en as Record<string, string>)).toEqual(opt(vi as Record<string, string>));
  });

  it('falls back to the stored text for unknown keys', () => {
    expect(settingLabel(tEn, { key: 'future.setting', label: 'Nhãn mới' })).toBe('Nhãn mới');
    expect(settingOptionLabel(tEn, 'future.setting', { value: 'a', label: 'Tuỳ chọn' })).toBe('Tuỳ chọn');
  });

  it('localizes select option labels', () => {
    expect(settingOptionLabel(tEn, 'stt.device', { value: 'auto', label: 'auto (khuyến nghị)' })).toBe(
      'auto (recommended)',
    );
    expect(settingOptionLabel(tVi, 'stt.device', { value: 'auto', label: 'x' })).toBe('auto (khuyến nghị)');
  });
});

describe('localizeIntegrityNotice', () => {
  const VI_REVIEW =
    'Đây là tín hiệu tham khảo cho người duyệt, không phải kết luận tự động. ' +
    'Hãy xem bằng chứng (dòng thời gian, ảnh, đoạn ghi) trước khi quyết định.';

  it('maps stored Vietnamese notices to the viewer locale', () => {
    expect(localizeIntegrityNotice(tEn, VI_REVIEW)).toBe(en['integrity.notice.review' as keyof typeof en]);
    expect(localizeIntegrityNotice(tEn, 'Tín hiệu tham khảo cho người duyệt, không phải kết luận.')).toBe(
      en['integrity.notice.secondVoice' as keyof typeof en],
    );
    expect(localizeIntegrityNotice(tVi, VI_REVIEW)).toBe(VI_REVIEW);
  });

  it('shows unknown text as stored and ignores empty values', () => {
    expect(localizeIntegrityNotice(tEn, 'Something new')).toBe('Something new');
    expect(localizeIntegrityNotice(tEn, '')).toBeNull();
    expect(localizeIntegrityNotice(tEn, undefined)).toBeNull();
  });
});

describe('locale parity for new UI strings', () => {
  it('mailBulk / mailEditor keys exist in both catalogues', () => {
    const pick = (c: Record<string, string>) =>
      Object.keys(c).filter((k) => /^(mailBulk|mailEditor)\./.test(k)).sort();
    expect(pick(en as Record<string, string>)).toEqual(pick(vi as Record<string, string>));
    expect(pick(en as Record<string, string>).length).toBeGreaterThan(40);
  });
});
