import { AudioIngressService } from './audio-ingress.service';
import { FlowState } from './audio-flow-controller';

describe('AudioIngressService', () => {
  function setup() {
    const streams = {
      sendAudioChunk: jest.fn(),
      rotateListeningStream: jest.fn(),
      endStream: jest.fn(),
      setSessionAudioFormat: jest.fn(),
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
    // The declared uplink format is session state and is released too.
    expect(streams.setSessionAudioFormat).toHaveBeenCalledWith(
      'session-1',
      undefined,
    );
    jest.useRealTimers();
  });
  it('flushes a coalesced short final for its own turn (map is keyed per turn)', () => {
    const { service, streams, events } = setup();
    service.rotateListening(
      'session-1',
      'user-1',
      'question-1',
      'en',
      [],
      'turn-1',
    );
    const callbacks = streams.rotateListeningStream.mock.calls[0][2];
    callbacks.onTranscriptFinal('yes I do');
    expect(events.transcript).not.toHaveBeenCalled();

    service.flushCoalescedTranscript('session-1', 'user-1');

    expect(events.transcript).toHaveBeenCalledTimes(1);
    expect(events.transcript).toHaveBeenCalledWith(
      'user-1',
      'yes I do',
      true,
      'question-1',
      'turn-1',
    );

    // Flushing drains the buffer and never touches another session.
    service.flushCoalescedTranscript('session-1', 'user-1');
    expect(events.transcript).toHaveBeenCalledTimes(1);
    service.clearSession('session-1');
  });

  it('does not flush a final discarded after no_answer', () => {
    const { service, streams, events } = setup();
    service.rotateListening(
      'session-1',
      'user-1',
      'question-1',
      'en',
      [],
      'turn-1',
    );
    const callbacks = streams.rotateListeningStream.mock.calls[0][2];
    callbacks.onTranscriptFinal('yes I do');
    expect(events.transcript).not.toHaveBeenCalled();
    service.discardUnacceptedFinals('session-1', 'turn-1');

    service.flushCoalescedTranscript('session-1', 'user-1');

    expect(events.transcript).not.toHaveBeenCalled();
    service.clearSession('session-1');
  });
  // --- Characterization (job 002 P12): pinned on the pre-split service ---

  it('forwards a READY chunk with the active question/turn and drops callbacks of a stale turn', () => {
    const { service, streams, events } = setup();
    service.rotateListening(
      'session-1',
      'user-1',
      'question-1',
      'en',
      [],
      'turn-1',
    );
    service.handleChunk('session-1', 'user-1', Buffer.from('audio'), 'en', []);

    expect(streams.sendAudioChunk).toHaveBeenCalledWith(
      'session-1',
      Buffer.from('audio'),
      expect.any(Object),
      false,
      'en',
      [],
      'question-1',
      'turn-1',
    );
    const staleCallbacks = streams.rotateListeningStream.mock.calls[0][2];
    service.rotateListening(
      'session-1',
      'user-1',
      'question-2',
      'en',
      [],
      'turn-2',
    );
    staleCallbacks.onTranscriptPartial('late partial');
    staleCallbacks.onTranscriptFinal(
      'late final from the previous turn of the candidate',
    );
    expect(events.transcript).not.toHaveBeenCalled();

    const liveCallbacks = streams.rotateListeningStream.mock.calls[1][2];
    liveCallbacks.onTranscriptPartial('hello');
    expect(events.transcript).toHaveBeenCalledWith(
      'user-1',
      'hello',
      false,
      'question-2',
      'turn-2',
    );
    service.clearSession('session-1');
  });

  it('rotating to the same turn is a no-op and a new turn clears provisional context', () => {
    const { service, streams } = setup();
    service.rotateListening(
      'session-1',
      'user-1',
      'question-1',
      'en',
      [],
      'turn-1',
    );
    service.rotateListening(
      'session-1',
      'user-1',
      'question-1',
      'en',
      [],
      'turn-1',
    );
    expect(streams.rotateListeningStream).toHaveBeenCalledTimes(1);
    expect(streams.rotateListeningStream).toHaveBeenCalledWith(
      'session-1',
      'question-1',
      expect.any(Object),
      'en',
      [],
      'turn-1',
    );
    const callbacks = streams.rotateListeningStream.mock.calls[0][2];
    callbacks.onTranscriptPartial('Tôi chọn IT vì thích xây dựng sản phẩm');
    callbacks.onTranscriptPartial('Tôi chọn IT vì thích xây dựng sản phẩm');
    expect(
      service.getStableConversationalContext('session-1', 'turn-1'),
    ).not.toBeNull();

    service.rotateListening(
      'session-1',
      'user-1',
      'question-2',
      'en',
      [],
      'turn-2',
    );
    expect(
      service.getStableConversationalContext('session-1', 'turn-1'),
    ).toBeNull();
    expect(service.getStableConversationalContext('session-1')).toBeNull();
    service.clearSession('session-1');
  });

  it('touches the idle rule before emitting a partial and an accepted final', () => {
    const { streams, events } = setup();
    const activity = { touchInput: jest.fn() };
    const service = new AudioIngressService(
      streams as any,
      events as any,
      activity as any,
    );
    service.rotateListening(
      'session-1',
      'user-1',
      'question-1',
      'en',
      [],
      'turn-1',
    );
    const callbacks = streams.rotateListeningStream.mock.calls[0][2];

    callbacks.onTranscriptPartial('I chose');
    callbacks.onTranscriptFinal(
      'I chose IT because I love building products people use every day',
    );

    expect(activity.touchInput).toHaveBeenCalledTimes(2);
    expect(activity.touchInput).toHaveBeenCalledWith('session-1');
    expect(events.transcript).toHaveBeenCalledTimes(2);
    expect(events.transcript).toHaveBeenLastCalledWith(
      'user-1',
      'I chose IT because I love building products people use every day',
      true,
      'question-1',
      'turn-1',
    );
    const touchOrder = activity.touchInput.mock.invocationCallOrder;
    const emitOrder = events.transcript.mock.invocationCallOrder;
    expect(touchOrder[0]).toBeLessThan(emitOrder[0]);
    expect(touchOrder[1]).toBeLessThan(emitOrder[1]);
    service.clearSession('session-1');
  });

  it('reports a gRPC stream error as disconnected, dedupes assembled audio and relays TTS', () => {
    const { service, streams, events } = setup();
    service.rotateListening(
      'session-1',
      'user-1',
      'question-1',
      'en',
      [],
      'turn-1',
    );
    const callbacks = streams.rotateListeningStream.mock.calls[0][2];

    callbacks.onError(new Error('boom'));
    expect(events.streamStatus).toHaveBeenCalledWith('user-1', 'disconnected');

    callbacks.onAudioAssembled('', 'question-1', 'audio/s1/q1.wav');
    callbacks.onAudioAssembled('session-1', 'question-1', 'audio/s1/q1.wav');
    expect(events.audioAssembled).toHaveBeenCalledTimes(1);
    expect(events.audioAssembled).toHaveBeenCalledWith(
      'user-1',
      'session-1',
      'audio/s1/q1.wav',
    );

    const tts = Buffer.from('tts');
    callbacks.onTTSAudio(tts);
    expect(events.audioResponse).toHaveBeenCalledWith('user-1', tts);
    expect(() => callbacks.onEnd()).not.toThrow();
    service.clearSession('session-1');
  });

  it('maps flow signals to connected/buffering and ignores unknown sessions', () => {
    const { service, streams, events } = setup();
    service.handleFlowControl('unknown', FlowState.WAIT);
    expect(events.streamStatus).not.toHaveBeenCalled();

    service.rotateListening(
      'session-1',
      'user-1',
      'question-1',
      'en',
      [],
      'turn-1',
    );
    const callbacks = streams.rotateListeningStream.mock.calls[0][2];
    callbacks.onFlowControl(FlowState.WAIT);
    callbacks.onFlowControl(FlowState.READY);
    expect(events.streamStatus.mock.calls).toEqual([
      ['user-1', 'buffering'],
      ['user-1', 'connected'],
    ]);
    service.pauseInactivity('session-1');
    service.resumeInactivity('session-1');
    service.pauseInactivity('unknown');
    service.clearSession('session-1');
  });

  it('clearSession releases state in transport order and forgets the flow controller', () => {
    const { service, streams, events } = setup();
    service.rotateListening(
      'session-1',
      'user-1',
      'question-1',
      'en',
      [],
      'turn-1',
    );
    service.handleChunk('session-1', 'user-1', Buffer.from('audio'), 'en', []);
    const callbacks = streams.rotateListeningStream.mock.calls[0][2];
    callbacks.onTranscriptFinal('yes I do');

    service.clearSession('session-1');

    expect(service.getFlowController('session-1')).toBeUndefined();
    expect(streams.endStream).toHaveBeenCalledWith('session-1');
    expect(streams.setSessionAudioFormat).toHaveBeenCalledWith(
      'session-1',
      undefined,
    );
    expect(streams.endStream.mock.invocationCallOrder[0]).toBeLessThan(
      streams.setSessionAudioFormat.mock.invocationCallOrder[0],
    );
    // Turn-bound buffers are gone: nothing left to flush.
    service.flushCoalescedTranscript('session-1', 'user-1');
    expect(events.transcript).not.toHaveBeenCalled();
    expect(
      service.getStableConversationalContext('session-1', 'turn-1'),
    ).toBeNull();
  });

  it('setAudioFormat forwards the declared uplink container to the stream manager', () => {
    const { service, streams } = setup();
    service.setAudioFormat('session-1', 'audio/webm' as any);
    expect(streams.setSessionAudioFormat).toHaveBeenCalledWith(
      'session-1',
      'audio/webm',
    );
  });
});
