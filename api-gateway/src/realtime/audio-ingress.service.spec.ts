import { AudioIngressService } from './audio-ingress.service';
import { FlowState } from './audio-flow-controller';

describe('AudioIngressService', () => {
  function setup() {
    const streams = {
      sendAudioChunk: jest.fn(),
      rotateListeningStream: jest.fn(),
      endStream: jest.fn(),
    };
    const events = {
      transcript: jest.fn(),
      streamStatus: jest.fn(),
      dataLoss: jest.fn(),
      audioAssembled: jest.fn(),
      audioResponse: jest.fn(),
    };
    return {
      streams,
      events,
      service: new AudioIngressService(streams as any, events as any),
    };
  }

  it('owns the per-session flow controller and routes READY/WAIT state to the emitter', () => {
    const { service, events } = setup();
    service.handleChunk('session-1', 'user-1', Buffer.from('audio'), 'en', []);

    expect(service.getFlowController('session-1')).toBeDefined();
    service.handleFlowControl('session-1', FlowState.WAIT);
    expect(events.streamStatus).toHaveBeenCalledWith('user-1', 'buffering');
    service.clearSession('session-1');
  });

  it('rotates a listening stream only for answerable question IDs', () => {
    const { service, streams } = setup();
    service.rotateListening('session-1', 'user-1', 'question-1', 'en', []);
    service.rotateListening(
      'session-1',
      'user-1',
      'session-1-closing',
      'en',
      [],
    );

    expect(streams.rotateListeningStream).toHaveBeenCalledTimes(1);
    expect(streams.rotateListeningStream).toHaveBeenCalledWith(
      'session-1',
      'question-1',
      expect.any(Object),
      'en',
      [],
    );
    service.clearSession('session-1');
  });

  it('keeps only a stable partial as non-scorable conversational context', () => {
    const { service, streams } = setup();
    service.rotateListening('session-1', 'user-1', 'question-1', 'vi', []);
    const callbacks = streams.rotateListeningStream.mock.calls[0][2];

    callbacks.onTranscriptPartial('Tôi chọn IT vì thích xây dựng sản phẩm');
    callbacks.onTranscriptPartial('Tôi chọn IT vì thích xây dựng sản phẩm');

    expect(service.getStableConversationalContext('session-1')).toEqual(
      expect.objectContaining({
        text: 'Tôi chọn IT vì thích xây dựng sản phẩm',
        source: 'partial_fallback',
      }),
    );
    service.clearSession('session-1');
  });

  it('reports microphone checking, not a dead connection, after audio inactivity', () => {
    jest.useFakeTimers();
    const { service, events } = setup();
    service.handleChunk('session-1', 'user-1', Buffer.from('audio'), 'vi', []);

    jest.advanceTimersByTime(45_000);

    expect(events.streamStatus).toHaveBeenCalledWith(
      'user-1',
      'checking_microphone',
    );
    service.clearSession('session-1');
    jest.useRealTimers();
  });

  it('releases local buffers after disconnect grace, but a reconnect cancels cleanup', () => {
    jest.useFakeTimers();
    const { service, streams } = setup();
    service.rotateListening('session-1', 'user-1', 'question-1', 'vi', []);
    service.deferSessionCleanup('session-1');
    service.resumeSession('session-1');

    jest.advanceTimersByTime(20_000);
    expect(streams.endStream).not.toHaveBeenCalled();

    service.deferSessionCleanup('session-1');
    jest.advanceTimersByTime(20_000);
    expect(streams.endStream).toHaveBeenCalledWith('session-1');
    jest.useRealTimers();
  });
});
