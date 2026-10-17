import { Test, TestingModule } from '@nestjs/testing';
import { AudioStreamManager } from './audio-stream-manager';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
import { Logger } from '@nestjs/common';
import type { ClientReadableStream } from '@grpc/grpc-js';
import type { AudioChunk } from '../../../generated/ts/ai_service';

describe('AudioStreamManager', () => {
  let service: AudioStreamManager;
  let grpcClientService: GrpcClientService;

  class MockAudioStream {
    listeners: Record<string, Function[]> = {};
    on = jest.fn((event: string, cb: Function) => {
      if (!this.listeners[event]) {
        this.listeners[event] = [];
      }
      this.listeners[event].push(cb);
      return this;
    });
    write = jest.fn();
    end = jest.fn();
    cancel = jest.fn();

    emit(event: string, ...args: any[]) {
      const handlers = this.listeners[event] || [];
      for (const handler of handlers) {
        handler(...args);
      }
    }
  }

  const mockTtsStream = {
    on: jest.fn(),
    cancel: jest.fn(),
  };

  const mockGrpcClientService = {
    createAudioStream: jest.fn(() => new MockAudioStream()),
    createTTSStream: jest.fn(() => mockTtsStream),
    recordSuccess: jest.fn(),
    recordFailure: jest.fn(),
  };

  const mockLogger = {
    debug: jest.fn(),
    log: jest.fn(),
    error: jest.fn(),
  };

  const createCallbacks = () => ({
    onTranscriptPartial: jest.fn(),
    onTranscriptFinal: jest.fn(),
    onFlowControl: jest.fn(),
    onAudioAssembled: jest.fn(),
    onTTSAudio: jest.fn(),
    onError: jest.fn(),
    onEnd: jest.fn(),
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AudioStreamManager,
        {
          provide: GrpcClientService,
          useValue: mockGrpcClientService,
        },
        {
          provide: Logger,
          useValue: mockLogger,
        },
      ],
    }).compile();

    service = module.get<AudioStreamManager>(AudioStreamManager);
    grpcClientService = module.get<GrpcClientService>(GrpcClientService);
    jest.clearAllMocks();
  });

  describe('stream generation tracking', () => {
    it('should create a new stream with generation 1', () => {
      const sessionId = 'session-1';
      const callbacks = createCallbacks();

      const result = service.getOrCreateStream(sessionId, callbacks);

      expect(result.streamGeneration).toBe(1);
      expect(service['activeStreams'].has(sessionId)).toBe(true);
    });

    it('should increment stream generation when stream is recreated after questionId change', () => {
      const sessionId = 'session-1';
      const callbacks = createCallbacks();

      // Create first stream with question-1
      const stream1 = service.getOrCreateStream(
        sessionId,
        callbacks,
        undefined,
        undefined,
        'question-1',
      );
      expect(stream1.streamGeneration).toBe(1);

      // Create second stream with question-2 - should recreate with generation 2
      const stream2 = service.getOrCreateStream(
        sessionId,
        callbacks,
        undefined,
        undefined,
        'question-2',
      );
      expect(stream2.streamGeneration).toBe(2);
    });

    it('should increment stream generation when stream is recreated after turnId change', () => {
      const sessionId = 'session-1';
      const callbacks = createCallbacks();

      // Create first stream with turn-1
      const stream1 = service.getOrCreateStream(
        sessionId,
        callbacks,
        undefined,
        undefined,
        undefined,
        'turn-1',
      );
      expect(stream1.streamGeneration).toBe(1);

      // Create second stream with turn-2 - should recreate with generation 2
      const stream2 = service.getOrCreateStream(
        sessionId,
        callbacks,
        undefined,
        undefined,
        undefined,
        'turn-2',
      );
      expect(stream2.streamGeneration).toBe(2);
    });

    it('should return existing stream without incrementing generation for same questionId and turnId', () => {
      const sessionId = 'session-1';
      const callbacks = createCallbacks();

      const stream1 = service.getOrCreateStream(
        sessionId,
        callbacks,
        undefined,
        undefined,
        'question-1',
        'turn-1',
      );
      const generation1 = stream1.streamGeneration;

      // Get same stream again with same questionId and turnId
      const stream2 = service.getOrCreateStream(
        sessionId,
        callbacks,
        undefined,
        undefined,
        'question-1',
        'turn-1',
      );
      const generation2 = stream2.streamGeneration;

      expect(generation1).toBe(generation2);
      expect(generation1).toBe(1);
    });
  });

  describe('duplicate session handling', () => {
    it('should not create duplicate streams for the same session with same questionId', () => {
      const sessionId = 'session-1';
      const callbacks = createCallbacks();

      service.getOrCreateStream(
        sessionId,
        callbacks,
        undefined,
        undefined,
        'q1',
      );
      const firstStreamCount = service['activeStreams'].size;

      // Try to create another stream for the same session with same questionId
      service.getOrCreateStream(
        sessionId,
        callbacks,
        undefined,
        undefined,
        'q1',
      );
      const secondStreamCount = service['activeStreams'].size;

      expect(firstStreamCount).toBe(secondStreamCount);
      expect(secondStreamCount).toBe(1);
    });

    it('should clean up stream when ending', () => {
      const sessionId = 'session-1';
      const callbacks = createCallbacks();

      service.getOrCreateStream(sessionId, callbacks);
      expect(service['activeStreams'].has(sessionId)).toBe(true);

      service.endStream(sessionId);
      expect(service['activeStreams'].has(sessionId)).toBe(false);
    });

    it('should allow creating new stream after cleanup', () => {
      const sessionId = 'session-1';
      const callbacks = createCallbacks();

      // Create and end first stream
      const stream1 = service.getOrCreateStream(sessionId, callbacks);
      expect(stream1.streamGeneration).toBe(1);
      service.endStream(sessionId);

      // Create new stream - should have generation 2
      const stream2 = service.getOrCreateStream(sessionId, callbacks);
      expect(stream2.streamGeneration).toBe(2);
    });
  });

  describe('TTS cancellation', () => {
    it('should cancel TTS stream when requested', () => {
      const sessionId = 'session-1';
      const questionId = 'question-1';

      // TTS stream is created internally, we need to mock the internal call
      // We can't directly call createTTSStream from tests since it's not exposed
      // Instead, we test cancelTTS on an existing stream
      // Partial double: cancelTTS only touches cancel()/on().
      service['activeTtsStreams'].set(
        sessionId,
        mockTtsStream as unknown as ClientReadableStream<AudioChunk>,
      );

      const result = service.cancelTTS(sessionId);

      expect(result).toBe(true);
      expect(mockTtsStream.cancel).toHaveBeenCalled();
      expect(service['activeTtsStreams'].has(sessionId)).toBe(false);
    });

    it('should return false when cancelling non-existent TTS stream', () => {
      const result = service.cancelTTS('non-existent-session');
      expect(result).toBe(false);
    });
  });

  describe('stream recreation', () => {
    it('should recreate stream when questionId changes', () => {
      const sessionId = 'session-1';
      const callbacks = createCallbacks();

      service.getOrCreateStream(
        sessionId,
        callbacks,
        undefined,
        undefined,
        'q1',
      );
      expect(service['activeStreams'].size).toBe(1);

      service.getOrCreateStream(
        sessionId,
        callbacks,
        undefined,
        undefined,
        'q2',
      );
      expect(service['activeStreams'].size).toBe(1);
      // The stream should have been recreated
    });

    it('should recreate stream when turnId changes', () => {
      const sessionId = 'session-1';
      const callbacks = createCallbacks();

      service.getOrCreateStream(
        sessionId,
        callbacks,
        undefined,
        undefined,
        undefined,
        't1',
      );
      expect(service['activeStreams'].size).toBe(1);

      service.getOrCreateStream(
        sessionId,
        callbacks,
        undefined,
        undefined,
        undefined,
        't2',
      );
      expect(service['activeStreams'].size).toBe(1);
      // The stream should have been recreated
    });
  });

  describe('stream generation isolation and stale callback protection', () => {
    const sessionId = 'race-session';

    it('should ignore delayed audio result from generation A after replacement by generation B', () => {
      const callbacksA = createCallbacks();
      const callbacksB = createCallbacks();

      const sessionStreamA = service.getOrCreateStream(
        sessionId,
        callbacksA,
        undefined,
        undefined,
        'q1',
        't1',
      );
      const streamA = sessionStreamA.stream as unknown as MockAudioStream;
      expect(sessionStreamA.streamGeneration).toBe(1);

      // Recreate / replace with generation B
      const sessionStreamB = service.getOrCreateStream(
        sessionId,
        callbacksB,
        undefined,
        undefined,
        'q2',
        't2',
      );
      const streamB = sessionStreamB.stream as unknown as MockAudioStream;
      expect(sessionStreamB.streamGeneration).toBe(2);
      expect(service['activeStreams'].get(sessionId)?.streamGeneration).toBe(2);

      // Delayed data from generation A arrives
      streamA.emit('data', {
        transcription: { text: 'stale transcript from gen A', isFinal: true },
      });

      expect(callbacksA.onTranscriptFinal).not.toHaveBeenCalled();
      expect(callbacksA.onTranscriptPartial).not.toHaveBeenCalled();
      expect(callbacksB.onTranscriptFinal).not.toHaveBeenCalled();
      expect(service['activeStreams'].get(sessionId)?.streamGeneration).toBe(2);
    });

    it('should ignore delayed error from generation A after replacement by generation B without affecting B', () => {
      const callbacksA = createCallbacks();
      const callbacksB = createCallbacks();

      const sessionStreamA = service.getOrCreateStream(
        sessionId,
        callbacksA,
        undefined,
        undefined,
        'q1',
        't1',
      );
      const streamA = sessionStreamA.stream as unknown as MockAudioStream;
      expect(sessionStreamA.streamGeneration).toBe(1);

      // Generation B becomes authoritative
      const sessionStreamB = service.getOrCreateStream(
        sessionId,
        callbacksB,
        undefined,
        undefined,
        'q2',
        't2',
      );
      const streamB = sessionStreamB.stream as unknown as MockAudioStream;
      expect(sessionStreamB.streamGeneration).toBe(2);

      // Delayed error from generation A arrives
      const staleError = new Error('stale error from stream A');
      streamA.emit('error', staleError);

      // Callbacks must NOT be called
      expect(callbacksA.onError).not.toHaveBeenCalled();
      expect(callbacksB.onError).not.toHaveBeenCalled();

      // Generation B must NOT be removed, reset, closed, or cancelled
      expect(service.hasActiveStream(sessionId)).toBe(true);
      expect(service['activeStreams'].get(sessionId)?.streamGeneration).toBe(2);
      expect(streamB.end).not.toHaveBeenCalled();
      expect(streamB.cancel).not.toHaveBeenCalled();
    });

    it('should ignore delayed end from generation A after replacement by generation B without affecting B', () => {
      const callbacksA = createCallbacks();
      const callbacksB = createCallbacks();

      const sessionStreamA = service.getOrCreateStream(
        sessionId,
        callbacksA,
        undefined,
        undefined,
        'q1',
        't1',
      );
      const streamA = sessionStreamA.stream as unknown as MockAudioStream;
      expect(sessionStreamA.streamGeneration).toBe(1);

      // Generation B becomes authoritative
      const sessionStreamB = service.getOrCreateStream(
        sessionId,
        callbacksB,
        undefined,
        undefined,
        'q2',
        't2',
      );
      const streamB = sessionStreamB.stream as unknown as MockAudioStream;
      expect(sessionStreamB.streamGeneration).toBe(2);

      // Delayed end from generation A arrives
      streamA.emit('end');

      // Callbacks must NOT be called
      expect(callbacksA.onEnd).not.toHaveBeenCalled();
      expect(callbacksB.onEnd).not.toHaveBeenCalled();

      // Generation B must NOT be removed, reset, closed, or cancelled
      expect(service.hasActiveStream(sessionId)).toBe(true);
      expect(service['activeStreams'].get(sessionId)?.streamGeneration).toBe(2);
      expect(streamB.end).not.toHaveBeenCalled();
      expect(streamB.cancel).not.toHaveBeenCalled();
    });

    it('should process result, error, and end normally for authoritative generation B', () => {
      const callbacksA = createCallbacks();
      const callbacksB = createCallbacks();

      service.getOrCreateStream(
        sessionId,
        callbacksA,
        undefined,
        undefined,
        'q1',
        't1',
      );

      const sessionStreamB = service.getOrCreateStream(
        sessionId,
        callbacksB,
        undefined,
        undefined,
        'q2',
        't2',
      );
      const streamB = sessionStreamB.stream as unknown as MockAudioStream;

      // Result on B works
      streamB.emit('data', {
        transcription: {
          text: 'authoritative final transcript',
          isFinal: true,
        },
      });
      expect(callbacksB.onTranscriptFinal).toHaveBeenCalledWith(
        'authoritative final transcript',
      );
      expect(callbacksA.onTranscriptFinal).not.toHaveBeenCalled();

      // FlowControl on B works
      streamB.emit('data', { flowControl: { signal: 'READY' } });
      expect(callbacksB.onFlowControl).toHaveBeenCalled();
      expect(callbacksA.onFlowControl).not.toHaveBeenCalled();

      // Audio assembled on B works
      streamB.emit('data', {
        assembly: {
          sessionId,
          questionId: 'q2',
          minioPath: 'audio/q2.wav',
        },
      });
      expect(callbacksB.onAudioAssembled).toHaveBeenCalledWith(
        sessionId,
        'q2',
        'audio/q2.wav',
      );
      expect(callbacksA.onAudioAssembled).not.toHaveBeenCalled();

      // End on B cleans up generation B and invokes callbacksB.onEnd
      streamB.emit('end');
      expect(callbacksB.onEnd).toHaveBeenCalledTimes(1);
      expect(callbacksA.onEnd).not.toHaveBeenCalled();
      expect(service.hasActiveStream(sessionId)).toBe(false);
    });

    it('should process error on authoritative generation B and cleanly delete session stream', () => {
      const callbacksA = createCallbacks();
      const callbacksB = createCallbacks();

      service.getOrCreateStream(
        sessionId,
        callbacksA,
        undefined,
        undefined,
        'q1',
        't1',
      );

      const sessionStreamB = service.getOrCreateStream(
        sessionId,
        callbacksB,
        undefined,
        undefined,
        'q2',
        't2',
      );
      const streamB = sessionStreamB.stream as unknown as MockAudioStream;

      const realError = new Error('active stream B network fault');
      streamB.emit('error', realError);

      expect(callbacksB.onError).toHaveBeenCalledWith(realError);
      expect(callbacksA.onError).not.toHaveBeenCalled();
      expect(service.hasActiveStream(sessionId)).toBe(false);
    });

    it('should handle multiple delayed stale callbacks from generation A with no side effects on B', () => {
      const callbacksA = createCallbacks();
      const callbacksB = createCallbacks();

      const sessionStreamA = service.getOrCreateStream(
        sessionId,
        callbacksA,
        undefined,
        undefined,
        'q1',
        't1',
      );
      const streamA = sessionStreamA.stream as unknown as MockAudioStream;

      const sessionStreamB = service.getOrCreateStream(
        sessionId,
        callbacksB,
        undefined,
        undefined,
        'q2',
        't2',
      );
      const streamB = sessionStreamB.stream as unknown as MockAudioStream;

      // Stream A fires multiple delayed events in arbitrary order
      streamA.emit('data', {
        transcription: { text: 'stale partial', isFinal: false },
      });
      streamA.emit('data', { flowControl: { signal: 'WAIT' } });
      streamA.emit('data', {
        assembly: { sessionId, questionId: 'q1', minioPath: 'stale.wav' },
      });
      streamA.emit('error', new Error('stale error 1'));
      streamA.emit('end');
      streamA.emit('error', new Error('stale error 2'));

      // None of A callbacks called
      expect(callbacksA.onTranscriptPartial).not.toHaveBeenCalled();
      expect(callbacksA.onFlowControl).not.toHaveBeenCalled();
      expect(callbacksA.onAudioAssembled).not.toHaveBeenCalled();
      expect(callbacksA.onError).not.toHaveBeenCalled();
      expect(callbacksA.onEnd).not.toHaveBeenCalled();

      // None of B callbacks called by A's events
      expect(callbacksB.onTranscriptPartial).not.toHaveBeenCalled();
      expect(callbacksB.onFlowControl).not.toHaveBeenCalled();
      expect(callbacksB.onAudioAssembled).not.toHaveBeenCalled();
      expect(callbacksB.onError).not.toHaveBeenCalled();
      expect(callbacksB.onEnd).not.toHaveBeenCalled();

      // Stream B is still fully operational
      expect(service.hasActiveStream(sessionId)).toBe(true);
      expect(service['activeStreams'].get(sessionId)?.streamGeneration).toBe(2);

      // Now stream B processes data and ends cleanly
      streamB.emit('data', {
        transcription: { text: 'valid partial on B', isFinal: false },
      });
      expect(callbacksB.onTranscriptPartial).toHaveBeenCalledWith(
        'valid partial on B',
      );

      streamB.emit('end');
      expect(callbacksB.onEnd).toHaveBeenCalledTimes(1);
      expect(service.hasActiveStream(sessionId)).toBe(false);
    });

    it('should ignore delayed error and end from generation A after explicit endStream()', () => {
      const callbacksA = createCallbacks();
      const sessionStreamA = service.getOrCreateStream(
        sessionId,
        callbacksA,
        undefined,
        undefined,
        'q1',
        't1',
      );
      const streamA = sessionStreamA.stream as unknown as MockAudioStream;

      // Explicitly end stream
      service.endStream(sessionId);
      expect(service.hasActiveStream(sessionId)).toBe(false);

      // Delayed error and end arrive from the now-ended stream A
      expect(() => {
        streamA.emit('error', new Error('delayed post-end error'));
        streamA.emit('end');
      }).not.toThrow();

      expect(callbacksA.onError).not.toHaveBeenCalled();
      expect(callbacksA.onEnd).not.toHaveBeenCalled();
      expect(service.hasActiveStream(sessionId)).toBe(false);
    });

    it('should protect generation B when stream replacement occurs via rotateListeningStream', () => {
      const callbacksA = createCallbacks();
      const callbacksB = createCallbacks();

      const sessionStreamA = service.getOrCreateStream(
        sessionId,
        callbacksA,
        undefined,
        undefined,
        'q1',
        't1',
      );
      const streamA = sessionStreamA.stream as unknown as MockAudioStream;
      expect(sessionStreamA.streamGeneration).toBe(1);

      // Rotate to q2 (this calls endStream internally and creates generation 2)
      const sessionStreamB = service.rotateListeningStream(
        sessionId,
        'q2',
        callbacksB,
        undefined,
        undefined,
        't2',
      );
      const streamB = sessionStreamB.stream as unknown as MockAudioStream;
      expect(sessionStreamB.streamGeneration).toBe(2);
      expect(service['activeStreams'].get(sessionId)?.streamGeneration).toBe(2);

      // Delayed stream A error and end fire after rotation
      streamA.emit('error', new Error('stream A aborted on rotate'));
      streamA.emit('end');

      expect(callbacksA.onError).not.toHaveBeenCalled();
      expect(callbacksA.onEnd).not.toHaveBeenCalled();
      expect(callbacksB.onError).not.toHaveBeenCalled();
      expect(callbacksB.onEnd).not.toHaveBeenCalled();

      // Generation B is still intact
      expect(service.hasActiveStream(sessionId)).toBe(true);
      expect(service['activeStreams'].get(sessionId)?.streamGeneration).toBe(2);
      expect(streamB.end).not.toHaveBeenCalled();
      expect(streamB.cancel).not.toHaveBeenCalled();

      // Generation B operates normally
      streamB.emit('data', {
        transcription: { text: 'turn 2 answer', isFinal: true },
      });
      expect(callbacksB.onTranscriptFinal).toHaveBeenCalledWith(
        'turn 2 answer',
      );

      streamB.emit('end');
      expect(callbacksB.onEnd).toHaveBeenCalledTimes(1);
      expect(service.hasActiveStream(sessionId)).toBe(false);
    });
  });
  describe('resilience: backoff, backpressure and circuit reporting', () => {
    const sessionId = 'session-r';
    const audio = (n: number) => Buffer.from([n]);
    const lastStream = () =>
      mockGrpcClientService.createAudioStream.mock.results.at(-1)!
        .value as MockAudioStream;
    const writtenBytes = (stream: MockAudioStream) =>
      stream.write.mock.calls.map(([chunk]) => chunk.data[0]);

    afterEach(() => {
      jest.useRealTimers();
    });

    it('backs off after a stream error instead of recreating on the next chunk, then replays held audio', () => {
      jest.useFakeTimers();
      const callbacks = createCallbacks();
      service.sendAudioChunk(sessionId, audio(1), callbacks);
      const first = lastStream();
      first.emit(
        'error',
        Object.assign(new Error('UNAVAILABLE'), { code: 14 }),
      );

      expect(mockGrpcClientService.recordFailure).toHaveBeenCalledWith('ai');
      expect(callbacks.onError).toHaveBeenCalledTimes(1);

      service.sendAudioChunk(sessionId, audio(2), callbacks);
      service.sendAudioChunk(sessionId, audio(3), callbacks);
      expect(mockGrpcClientService.createAudioStream).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(300);
      service.sendAudioChunk(sessionId, audio(4), callbacks);

      expect(mockGrpcClientService.createAudioStream).toHaveBeenCalledTimes(2);
      const second = lastStream();
      expect(writtenBytes(second)).toEqual([2, 3, 4]);
      expect(second.write.mock.calls.map(([c]) => c.sequenceNumber)).toEqual([
        1, 2, 3,
      ]);

      second.emit('data', { flowControl: { signal: 'READY' } });
      expect(mockGrpcClientService.recordSuccess).toHaveBeenCalledWith('ai');
      expect(service['backoffs'].has(sessionId)).toBe(false);
    });

    it('does not report a client-side CANCELLED as an AI Service failure', () => {
      const callbacks = createCallbacks();
      service.sendAudioChunk(sessionId, audio(1), callbacks);
      lastStream().emit(
        'error',
        Object.assign(new Error('CANCELLED'), { code: 1 }),
      );

      expect(mockGrpcClientService.recordFailure).not.toHaveBeenCalled();
      expect(service['backoffs'].has(sessionId)).toBe(false);
    });

    it('buffers instead of throwing when the circuit is open', () => {
      const callbacks = createCallbacks();
      mockGrpcClientService.createAudioStream.mockImplementationOnce(() => {
        throw new Error('Circuit breaker is OPEN');
      });

      expect(() =>
        service.sendAudioChunk(sessionId, audio(1), callbacks),
      ).not.toThrow();
      expect(callbacks.onError).toHaveBeenCalledTimes(1);
      expect(service['backoffs'].get(sessionId)?.pending).toHaveLength(1);
    });

    it('respects write() backpressure with a bounded drop-oldest queue until drain', () => {
      const callbacks = createCallbacks();
      service.sendAudioChunk(sessionId, audio(0), callbacks);
      const stream = lastStream();
      stream.write.mockReturnValueOnce(false);
      service.sendAudioChunk(sessionId, audio(1), callbacks);

      // Stream is now waiting for drain: these are queued, not written.
      for (let i = 2; i < 2 + 70; i += 1) {
        service.sendAudioChunk(sessionId, audio(i), callbacks);
      }
      expect(stream.write).toHaveBeenCalledTimes(2);
      const queued = service['activeStreams'].get(sessionId)!.queue!;
      expect(queued).toHaveLength(64);
      // The 6 oldest queued frames (2..7) were dropped.
      expect(queued[0].data[0]).toBe(8);

      stream.emit('drain');
      expect(stream.write).toHaveBeenCalledTimes(2 + 64);
      expect(queued).toHaveLength(0);
    });

    it('does not leak generation bookkeeping and keeps stale events ignored across endStream', () => {
      const callbacks = createCallbacks();
      const a = service.getOrCreateStream(sessionId, callbacks);
      service.endStream(sessionId);
      const b = service.getOrCreateStream(sessionId, callbacks);
      expect(b.streamGeneration).toBeGreaterThan(a.streamGeneration!);
      expect((service as any).streamGenerations).toBeUndefined();

      (a.stream as unknown as MockAudioStream).emit('end');
      expect(service.hasActiveStream(sessionId)).toBe(true);
    });
  });
});
