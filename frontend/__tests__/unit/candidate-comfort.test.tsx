/**
 * Pressure-free interview room: adaptive end-of-speech timing, the spoken
 * "give me a moment" hold, the voice-first support area, calm candidate copy.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/lib/i18n/en.json';
import vi_ from '@/lib/i18n/vi.json';
import {
  END_TURN_SILENCE_EXTENDED_MS,
  END_TURN_SILENCE_MS,
  EXTRA_THINK_TIME_MS,
  MAX_NO_ANSWER_PER_QUESTION,
  NO_SPEECH_SILENCE_MS,
  SILENCE_ADVANCE_TOTAL_MS,
  resolveEndTurnSilenceMs,
} from '@/lib/interview/timing';
import {
  clearThinkHold,
  requestExtraThinkTime,
  thinkHoldRemainingMs,
} from '@/lib/interview/think-time';

vi.mock('@/lib/i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'vi' }),
}));

import { RoomSupportActions } from '@/components/room-support-actions';

const LONG_DONE =
  'Tôi đã dùng Redis để cache phiên đăng nhập và giảm tải cho cơ sở dữ liệu chính rất nhiều.';

describe('adaptive end-of-speech silence', () => {
  it('uses 6 s for a finished, reasonably long answer', () => {
    expect(END_TURN_SILENCE_MS).toBe(6_000);
    expect(resolveEndTurnSilenceMs(LONG_DONE)).toBe(END_TURN_SILENCE_MS);
    expect(
      resolveEndTurnSilenceMs(
        'I used Redis to cache login sessions and it reduced load on the primary database a lot.',
      ),
    ).toBe(END_TURN_SILENCE_MS);
  });

  it('extends to 9 s when the sentence trails off (VI/EN connectives, fillers)', () => {
    expect(END_TURN_SILENCE_EXTENDED_MS).toBe(9_000);
    const base = 'Tôi đã dùng Redis để cache phiên đăng nhập và giảm tải cho cơ sở dữ liệu';
    expect(resolveEndTurnSilenceMs(`${base} và`)).toBe(9_000);
    expect(resolveEndTurnSilenceMs(`${base} thì`)).toBe(9_000);
    expect(resolveEndTurnSilenceMs(`${base} ừm`)).toBe(9_000);
    const enBase = 'I used Redis to cache login sessions and it reduced load on the database';
    expect(resolveEndTurnSilenceMs(`${enBase} because`)).toBe(9_000);
    expect(resolveEndTurnSilenceMs(`${enBase} and`)).toBe(9_000);
    expect(resolveEndTurnSilenceMs(`${enBase} um`)).toBe(9_000);
    expect(resolveEndTurnSilenceMs(`${enBase},`)).toBe(9_000);
  });

  it('extends to 9 s while the answer is still short', () => {
    expect(resolveEndTurnSilenceMs('Tôi dùng Redis.')).toBe(9_000);
    expect(resolveEndTurnSilenceMs('')).toBe(9_000);
  });
});

describe('silence ladder (client side of route_policy.go)', () => {
  it('nudges every 15 s and moves on only after >= 45 s total', () => {
    expect(NO_SPEECH_SILENCE_MS).toBe(15_000);
    expect(SILENCE_ADVANCE_TOTAL_MS).toBeGreaterThanOrEqual(45_000);
    expect(NO_SPEECH_SILENCE_MS * MAX_NO_ANSWER_PER_QUESTION).toBe(SILENCE_ADVANCE_TOTAL_MS);
  });
});

describe('think-time hold', () => {
  afterEach(() => clearThinkHold());

  it('holds for 30 s on the requesting turn only', () => {
    requestExtraThinkTime('turn-1', 1_000);
    expect(EXTRA_THINK_TIME_MS).toBe(30_000);
    expect(thinkHoldRemainingMs('turn-1', 1_000)).toBe(30_000);
    expect(thinkHoldRemainingMs('turn-1', 31_000)).toBe(0);
    expect(thinkHoldRemainingMs('turn-2', 2_000)).toBe(0);
  });
});

describe('RoomSupportActions (voice-first: no repeat / more-time buttons)', () => {
  beforeEach(() => clearThinkHold());
  afterEach(() => clearThinkHold());

  it('renders nothing while not listening', () => {
    const { container } = render(
      <RoomSupportActions turnId="t1" listening={false} onFinishAnswer={() => undefined} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('shows only the finish button plus the spoken hint', () => {
    render(<RoomSupportActions turnId="t1" listening onFinishAnswer={() => undefined} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toBe('room.support.finishAnswer');
    expect(screen.queryByRole('button', { name: /repeat|moreTime/ })).toBeNull();
    expect(screen.getByText('room.support.voiceHint')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a spoken hold on this turn shows the calm status line', () => {
    render(<RoomSupportActions turnId="t1" listening onFinishAnswer={() => undefined} />);
    act(() => {
      requestExtraThinkTime('t1');
    });
    expect(screen.getByRole('status').textContent).toBe('room.support.moreTimeActive');
  });

  it('finish answer button calls the handler', () => {
    const onFinish = vi.fn();
    render(<RoomSupportActions turnId="t1" listening onFinishAnswer={onFinish} />);
    fireEvent.click(screen.getByRole('button', { name: 'room.support.finishAnswer' }));
    expect(onFinish).toHaveBeenCalledOnce();
  });
});

describe('voice hint copy', () => {
  it('names the spoken phrases in both languages', () => {
    expect(vi_['room.support.voiceHint']).toContain('nhắc lại câu hỏi');
    expect(vi_['room.support.voiceHint']).toContain('cho tôi suy nghĩ chút');
    expect(en['room.support.voiceHint']).toContain('repeat the question');
    expect(en['room.support.voiceHint']).toContain('let me think');
    for (const dict of [vi_, en] as Record<string, string>[]) {
      expect(dict['room.support.repeat']).toBeUndefined();
      expect(dict['room.support.moreTime']).toBeUndefined();
    }
  });
});

describe('candidate-facing copy is calm and honest', () => {
  const candidateKeys = (dict: Record<string, string>) =>
    Object.entries(dict).filter(([k]) => /^(room|interview|invite)\./.test(k));

  it.each([
    ['vi', vi_ as Record<string, string>],
    ['en', en as Record<string, string>],
  ])('%s has no "violation"/"anti-cheat" wording', (_lang, dict) => {
    for (const [key, value] of candidateKeys(dict)) {
      expect(value, key).not.toMatch(/vi phạm|violation|anti-cheat|chống gian lận|gian lận/i);
    }
  });

  it('explains human review and how to recover', () => {
    expect(vi_['room.readyDetail']).toContain('người thật xem xét');
    expect(en['room.readyDetail']).toContain('real person reviews');
    expect(vi_['interview.pausedDetail']).toContain('{count}');
    expect(vi_['interview.pausedDetail']).toContain('Tiếp tục');
    expect(en['interview.pausedDetail']).toContain('{count}');
  });
});
