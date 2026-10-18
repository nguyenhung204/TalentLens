import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ postProctorEvents: vi.fn(async () => undefined) }));
vi.mock('@/lib/proctoring/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/proctoring/api')>()),
  postProctorEvents: api.postProctorEvents,
}));
vi.mock('@/lib/api-client', () => ({ apiFetch: vi.fn(), apiJson: vi.fn(), apiRequest: vi.fn() }));

import { useProctorReporter } from '@/lib/proctoring/use-proctor-reporter';

describe('useProctorReporter', () => {
  it('dedupes mic episodes, sends capture flags once, flushes with keepalive on pagehide', () => {
    const { result } = renderHook(() =>
      useProctorReporter({ sessionId: 's-1', getRecordingElapsedMs: () => 5_000 }),
    );
    act(() => {
      result.current.reportMicSignal({ signal: 'mic_muted', phase: 'start' });
      result.current.reportMicSignal({ signal: 'mic_muted', phase: 'start' }); // already open
      result.current.reportCaptureFlag('vision_unavailable');
      result.current.reportCaptureFlag('vision_unavailable');
    });
    expect(result.current.reporter.openCount).toBe(1);
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(api.postProctorEvents).toHaveBeenCalledTimes(1);
    const [sessionId, batch, opts] = api.postProctorEvents.mock.calls[0] as unknown as [
      string,
      { events: Array<{ type: string; endedAtMs?: number; meta?: Record<string, unknown> }> },
      { keepalive: boolean },
    ];
    expect(sessionId).toBe('s-1');
    expect(opts.keepalive).toBe(true);
    expect(batch.events.map((e) => e.type)).toEqual(['mic_muted', 'capture_flag']);
    expect(batch.events[0].endedAtMs).toBe(5_000);
    expect(batch.events[1].meta).toEqual({ flag: 'vision_unavailable' });
  });
});
