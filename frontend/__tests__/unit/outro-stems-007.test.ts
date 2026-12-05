import { describe, expect, it } from 'vitest';
import { isJunkTranscript, isSubstantiveAnswer } from '@/lib/interview/transcript';

/**
 * Job 007 (tester, round 1) — R-06b: every YouTube-outro stem is locked on its
 * own. The builder's test only checks phrases that carry two stems at once, so
 * deleting one stem would still pass.
 */
describe('R-06b outro stems, one by one', () => {
  it.each([
    'Nhớ đăng ký kênh nhé',
    'Để nhận thêm nhiều video mới',
    'Nhớ like và subscribe nhé',
    'Hãy subscribe cho kênh của mình',
    'Đừng quên để không bỏ lỡ những video tiếp theo',
    'NHỚ ĐĂNG KÝ KÊNH ĐỂ ỦNG HỘ',
  ])('%s is junk and never a substantive answer', (phrase) => {
    expect(isJunkTranscript(phrase)).toBe(true);
    expect(isSubstantiveAnswer(`${phrase} và cảm ơn các bạn đã xem hôm nay`)).toBe(false);
  });

  it('real answers that merely mention a channel or a video stay accepted', () => {
    expect(isJunkTranscript('Tôi đăng ký một kênh Kafka riêng cho từng dịch vụ thanh toán')).toBe(false);
    expect(isJunkTranscript('Tôi nhận thêm yêu cầu từ khách hàng rồi mới thiết kế lại API')).toBe(false);
  });
});
