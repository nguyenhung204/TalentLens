import {
  TtsPlaybackCallbacks,
  TtsPlaybackService,
} from './tts-playback.service';

function callbacks(): jest.Mocked<TtsPlaybackCallbacks> {
  return {
    isSuspended: jest.fn(() => false),
    pauseAudioIngress: jest.fn(),
    resumeAudioIngress: jest.fn(),
    sendAudio: jest.fn(),
    sendStreamState: jest.fn(),
    sendStreamConnected: jest.fn(),
    onStreamDelivered: jest.fn(),
  };
}

describe('TtsPlaybackService stream lifecycle', () => {
  it('marks a turn started before packets and ended only when gRPC ends', () => {
    const generateTTS = jest.fn();
    const service = new TtsPlaybackService(
      { generateTTS } as never,
      {} as never,
    );
    const sink = callbacks();

    service.request('u1', 's1', 'Xin chào bạn', 'vi', 'q1', sink);

    expect(sink.sendStreamState).toHaveBeenCalledWith(1, 'started');
    const handlers = generateTTS.mock.calls[0][1];
    handlers.onTTSAudio(Buffer.alloc(9_600));
    expect(sink.sendAudio).toHaveBeenCalledTimes(1);
    expect(sink.sendStreamState).not.toHaveBeenCalledWith(1, 'ended');

    handlers.onEnd();
    expect(sink.sendStreamState).toHaveBeenLastCalledWith(1, 'ended');
    expect(sink.onStreamDelivered).toHaveBeenCalledWith(100);
  });

  it('ignores callbacks from a cancelled stream after its replacement starts', () => {
    const generateTTS = jest.fn();
    const service = new TtsPlaybackService(
      { generateTTS } as never,
      {} as never,
    );
    const first = callbacks();
    const second = callbacks();

    service.request('u1', 's1', 'Câu một', 'vi', 'q1', first);
    const stale = generateTTS.mock.calls[0][1];
    service.request('u1', 's1', 'Câu hai', 'vi', 'q2', second);

    stale.onTTSAudio(Buffer.from('stale'));
    stale.onEnd();
    expect(first.sendAudio).not.toHaveBeenCalled();
    expect(first.sendStreamState).not.toHaveBeenCalledWith(1, 'ended');
    expect(second.sendStreamState).toHaveBeenCalledWith(2, 'started');
  });
});
