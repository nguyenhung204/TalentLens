import { describe, expect, it, vi } from 'vitest';
import {
  AudioUplink,
  OFFLINE_AUDIO_MAX_CHUNKS,
} from '@/lib/interview/audio-uplink';

function chunk(tag: number, bytes = 16): ArrayBuffer {
  const buf = new Uint8Array(bytes);
  buf[0] = tag;
  return buf.buffer;
}

function tagOf(buffer: ArrayBuffer): number {
  return new Uint8Array(buffer)[0]!;
}

function setup(opts: { connected?: boolean; canForward?: boolean } = {}) {
  const state = { connected: opts.connected ?? true, canForward: opts.canForward ?? true };
  const sent: number[] = [];
  const send = vi.fn((buffer: ArrayBuffer) => {
    if (!state.connected) return false;
    sent.push(tagOf(buffer));
    return true;
  });
  const restartSegment = vi.fn();
  const uplink = new AudioUplink({
    send,
    restartSegment,
    canForward: () => state.canForward,
  });
  return { uplink, send, restartSegment, sent, state };
}

describe('AudioUplink', () => {
  it('does not emit anything before the session join is acknowledged', () => {
    const { uplink, send } = setup();
    uplink.push(chunk(1), uplink.epoch);
    uplink.push(chunk(2), uplink.epoch);
    expect(send).not.toHaveBeenCalled();
    expect(uplink.pendingChunks).toBe(2);
  });

  it('flushes the buffered segment in order right after join', () => {
    const { uplink, sent, restartSegment } = setup();
    uplink.push(chunk(1), uplink.epoch);
    uplink.push(chunk(2), uplink.epoch);
    uplink.onJoined();
    expect(sent).toEqual([1, 2]);
    expect(restartSegment).not.toHaveBeenCalled();
    uplink.push(chunk(3), uplink.epoch);
    expect(sent).toEqual([1, 2, 3]);
  });

  it('never emits while disconnected and restarts the recorder segment', () => {
    const { uplink, send, restartSegment, state } = setup();
    uplink.onJoined();
    uplink.push(chunk(1), uplink.epoch);
    expect(send).toHaveBeenCalledTimes(1);

    state.connected = false;
    uplink.onDisconnected();
    expect(restartSegment).toHaveBeenCalledTimes(1);

    send.mockClear();
    uplink.push(chunk(2), uplink.epoch);
    uplink.push(chunk(3), uplink.epoch);
    expect(send).not.toHaveBeenCalled();

    state.connected = true;
    uplink.onJoined();
    expect(send.mock.calls.map(([b]) => tagOf(b as ArrayBuffer))).toEqual([2, 3]);
  });

  it('drops header-less chunks from the segment that predates the disconnect', () => {
    const { uplink, sent } = setup();
    uplink.onJoined();
    const oldEpoch = uplink.epoch;
    uplink.onDisconnected();
    // Blob→ArrayBuffer of an old-segment chunk resolves late.
    uplink.push(chunk(9), oldEpoch);
    uplink.push(chunk(10), uplink.epoch);
    uplink.onJoined();
    uplink.push(chunk(8), oldEpoch);
    expect(sent).toEqual([10]);
  });

  it('restarts the segment after join when there was nothing to flush but data was gated', () => {
    const { uplink, restartSegment, sent, state } = setup();
    uplink.onJoined();
    uplink.onDisconnected();
    restartSegment.mockClear();
    state.canForward = false; // TTS started while offline
    uplink.push(chunk(1), uplink.epoch);
    state.canForward = true;
    uplink.push(chunk(2), uplink.epoch);
    uplink.onJoined();
    expect(sent).toEqual([]);
    expect(restartSegment).toHaveBeenCalledTimes(1);
  });

  it('discards an overflowing offline buffer and restarts after join', () => {
    const onOverflow = vi.fn();
    const restartSegment = vi.fn();
    const sent: number[] = [];
    const uplink = new AudioUplink({
      send: (b) => {
        sent.push(tagOf(b));
        return true;
      },
      restartSegment,
      canForward: () => true,
      onOverflow,
    });
    for (let i = 0; i <= OFFLINE_AUDIO_MAX_CHUNKS; i++) {
      uplink.push(chunk(i % 200), uplink.epoch);
    }
    expect(onOverflow).toHaveBeenCalledTimes(1);
    uplink.onJoined();
    expect(sent).toEqual([]);
    expect(restartSegment).toHaveBeenCalledTimes(1);
    // Chunks produced before the restart are header-less: dropped.
    uplink.push(chunk(1), uplink.epoch - 1);
    uplink.push(chunk(2), uplink.epoch);
    expect(sent).toEqual([2]);
  });
});
