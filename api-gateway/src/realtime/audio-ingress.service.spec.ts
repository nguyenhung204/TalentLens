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
    service.rotateListening('session-1', 'user-1', 'session-1-closing', 'en', []);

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
});
