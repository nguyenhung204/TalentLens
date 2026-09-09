import { Test, TestingModule } from '@nestjs/testing';
import {
  AudioStreamManager,
  AudioStreamCallbacks,
} from './audio-stream-manager';
import { GrpcClientService } from '../grpc-client/grpc-client.service';
import { FlowState } from './audio-flow-controller';
import { FlowSignalType } from '../../../generated/ts/ai_service';
import { EventEmitter } from 'events';

// Mock the generated modules that pull in @grpc/grpc-js
jest.mock('../../../generated/ts/ai_service', () => ({
  AIServiceClient: jest.fn(),
  AIServiceServiceDefinition: {},
  AI_SERVICE_NAME: 'ai_service.AIService',
  FlowSignalType: { FLOW_SIGNAL_TYPE_UNSPECIFIED: 0, READY: 1, WAIT: 2 },
}));

jest.mock('../../../generated/ts/workflow_service', () => ({
  WorkflowServiceClient: jest.fn(),
  WorkflowServiceServiceDefinition: {},
  WORKFLOW_SERVICE_NAME: 'workflow_service.WorkflowService',
}));

jest.mock('../tracing-utils', () => ({
  injectTraceContextToGrpcMetadata: jest.fn(),
}));

/**
 * Creates a mock duplex stream (simulating ClientDuplexStream).
 */
function createMockDuplexStream() {
  const emitter = new EventEmitter();
  const stream = Object.assign(emitter, {
    write: jest.fn(),
    end: jest.fn(),
  });
  return stream;
}

/**
 * Creates a mock readable stream (simulating ClientReadableStream for TTS).
 */
function createMockReadableStream() {
  const emitter = new EventEmitter();
  return emitter;
}

describe('AudioStreamManager', () => {
  let manager: AudioStreamManager;
  let grpcClientService: jest.Mocked<GrpcClientService>;
  let mockDuplexStream: ReturnType<typeof createMockDuplexStream>;
  let mockTTSStream: ReturnType<typeof createMockReadableStream>;

  const mockCallbacks: AudioStreamCallbacks = {
    onTranscriptPartial: jest.fn(),
    onTranscriptFinal: jest.fn(),
    onFlowControl: jest.fn(),
    onAudioAssembled: jest.fn(),
    onTTSAudio: jest.fn(),
    onError: jest.fn(),
    onEnd: jest.fn(),
  };

  beforeEach(async () => {
    mockDuplexStream = createMockDuplexStream();
    mockTTSStream = createMockReadableStream();

    const mockGrpcClient = {
      createAudioStream: jest.fn().mockReturnValue(mockDuplexStream),
      createTTSStream: jest.fn().mockReturnValue(mockTTSStream),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AudioStreamManager,
        { provide: GrpcClientService, useValue: mockGrpcClient },
      ],
    }).compile();

    manager = module.get<AudioStreamManager>(AudioStreamManager);
    grpcClientService = module.get(GrpcClientService);
  });

  afterEach(() => {
    jest.clearAllMocks();
    manager.destroyAll();
  });

  describe('getOrCreateStream', () => {
    it('should create a new gRPC stream for a session', () => {
      const sessionStream = manager.getOrCreateStream(
        'session-1',
        mockCallbacks,
      );

      expect(grpcClientService.createAudioStream).toHaveBeenCalledTimes(1);
      expect(sessionStream.sessionId).toBe('session-1');
      expect(sessionStream.sequenceNumber).toBe(0);
    });

    it('should reuse an existing stream for the same session', () => {
      manager.getOrCreateStream('session-1', mockCallbacks);
      manager.getOrCreateStream('session-1', mockCallbacks);

      expect(grpcClientService.createAudioStream).toHaveBeenCalledTimes(1);
    });

    it('should create separate streams for different sessions', () => {
      manager.getOrCreateStream('session-1', mockCallbacks);
      manager.getOrCreateStream('session-2', mockCallbacks);

      expect(grpcClientService.createAudioStream).toHaveBeenCalledTimes(2);
    });

    it('should pass x-question-id metadata when questionId is set', () => {
      manager.getOrCreateStream(
        'session-1',
        mockCallbacks,
        'en',
        ['React'],
        'hr-q-1',
      );

      expect(grpcClientService.createAudioStream).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.anything(),
        }),
      );
      const call = (grpcClientService.createAudioStream as jest.Mock).mock
        .calls[0][0];
      const md = call.metadata as { get: (key: string) => string[] };
      expect(md.get('x-question-id')).toEqual(['hr-q-1']);
      expect(md.get('x-stt-hotwords')[0]).toContain('React');
    });
  });

  describe('rotateListeningStream', () => {
    it('ends previous stream and opens with the new question id', () => {
      const first = createMockDuplexStream();
      const second = createMockDuplexStream();
      (grpcClientService.createAudioStream as jest.Mock)
        .mockReturnValueOnce(first)
        .mockReturnValueOnce(second);

      manager.getOrCreateStream('session-1', mockCallbacks, 'en', [], 'q1');
      const rotated = manager.rotateListeningStream(
        'session-1',
        'q2',
        mockCallbacks,
        'en',
        [],
      );

      expect(first.end).toHaveBeenCalled();
      expect(rotated.questionId).toBe('q2');
      expect(grpcClientService.createAudioStream).toHaveBeenCalledTimes(2);
    });

    it('no-ops when question id is unchanged', () => {
      manager.getOrCreateStream('session-1', mockCallbacks, 'en', [], 'q1');
      manager.rotateListeningStream('session-1', 'q1', mockCallbacks, 'en', []);
      expect(grpcClientService.createAudioStream).toHaveBeenCalledTimes(1);
    });
  });

  describe('sendAudioChunk', () => {
    it('should write an AudioChunk to the gRPC stream', () => {
      const audioData = Buffer.from([0x01, 0x02, 0x03]);

      manager.sendAudioChunk('session-1', audioData, mockCallbacks);

      expect(mockDuplexStream.write).toHaveBeenCalledWith({
        data: audioData,
        sessionId: 'session-1',
        sequenceNumber: 1,
        isFinal: false,
      });
    });

    it('should increment sequence numbers for successive chunks', () => {
      const audioData = Buffer.from([0x01]);

      manager.sendAudioChunk('session-1', audioData, mockCallbacks);
      manager.sendAudioChunk('session-1', audioData, mockCallbacks);
      manager.sendAudioChunk('session-1', audioData, mockCallbacks);

      const calls = mockDuplexStream.write.mock.calls;
      expect(calls[0][0].sequenceNumber).toBe(1);
      expect(calls[1][0].sequenceNumber).toBe(2);
      expect(calls[2][0].sequenceNumber).toBe(3);
    });

    it('should send isFinal=true when specified', () => {
      const audioData = Buffer.from([0x01]);

      manager.sendAudioChunk('session-1', audioData, mockCallbacks, true);

      expect(mockDuplexStream.write).toHaveBeenCalledWith(
        expect.objectContaining({ isFinal: true }),
      );
    });
  });

  describe('gRPC stream response handling', () => {
    it('should call onTranscriptPartial for partial transcription results', () => {
      manager.getOrCreateStream('session-1', mockCallbacks);

      // Simulate AI Service sending a partial transcription
      // (@grpc/proto-loader returns oneof fields directly on the object)
      mockDuplexStream.emit('data', {
        transcription: { text: 'Hello wor', isFinal: false },
      });

      expect(mockCallbacks.onTranscriptPartial).toHaveBeenCalledWith(
        'Hello wor',
      );
      expect(mockCallbacks.onTranscriptFinal).not.toHaveBeenCalled();
    });

    it('should call onTranscriptFinal for final transcription results', () => {
      manager.getOrCreateStream('session-1', mockCallbacks);

      mockDuplexStream.emit('data', {
        transcription: { text: 'Hello world', isFinal: true },
      });

      expect(mockCallbacks.onTranscriptFinal).toHaveBeenCalledWith(
        'Hello world',
      );
      expect(mockCallbacks.onTranscriptPartial).not.toHaveBeenCalled();
    });

    it('should call onFlowControl with READY for READY signal', () => {
      manager.getOrCreateStream('session-1', mockCallbacks);

      mockDuplexStream.emit('data', {
        flowControl: { signal: FlowSignalType.READY },
      });

      expect(mockCallbacks.onFlowControl).toHaveBeenCalledWith(FlowState.READY);
    });

    it('should call onFlowControl with WAIT for WAIT signal', () => {
      manager.getOrCreateStream('session-1', mockCallbacks);

      mockDuplexStream.emit('data', {
        flowControl: { signal: FlowSignalType.WAIT },
      });

      expect(mockCallbacks.onFlowControl).toHaveBeenCalledWith(FlowState.WAIT);
    });

    it('should call onAudioAssembled when assembly result is received', () => {
      manager.getOrCreateStream('session-1', mockCallbacks);

      mockDuplexStream.emit('data', {
        assembly: {
          sessionId: 'session-1',
          questionId: 'q-001',
          minioPath: 's3://bucket/audio/session-1/q-001.wav',
          durationMs: 5000,
          fileSizeBytes: 80000,
        },
      });

      expect(mockCallbacks.onAudioAssembled).toHaveBeenCalledWith(
        'session-1',
        'q-001',
        's3://bucket/audio/session-1/q-001.wav',
      );
    });

    it('should handle null result gracefully', () => {
      manager.getOrCreateStream('session-1', mockCallbacks);

      // Should not throw
      mockDuplexStream.emit('data', { result: undefined });

      expect(mockCallbacks.onTranscriptPartial).not.toHaveBeenCalled();
      expect(mockCallbacks.onTranscriptFinal).not.toHaveBeenCalled();
      expect(mockCallbacks.onFlowControl).not.toHaveBeenCalled();
    });

    it('should call onError and clean up when stream errors', () => {
      manager.getOrCreateStream('session-1', mockCallbacks);
      expect(manager.hasActiveStream('session-1')).toBe(true);

      const error = new Error('gRPC connection lost');
      mockDuplexStream.emit('error', error);

      expect(mockCallbacks.onError).toHaveBeenCalledWith(error);
      expect(manager.hasActiveStream('session-1')).toBe(false);
    });

    it('should call onEnd and clean up when stream ends', () => {
      manager.getOrCreateStream('session-1', mockCallbacks);
      expect(manager.hasActiveStream('session-1')).toBe(true);

      mockDuplexStream.emit('end');

      expect(mockCallbacks.onEnd).toHaveBeenCalled();
      expect(manager.hasActiveStream('session-1')).toBe(false);
    });
  });

  describe('endStream', () => {
    it('should end the gRPC stream and remove from active streams', () => {
      manager.getOrCreateStream('session-1', mockCallbacks);
      expect(manager.hasActiveStream('session-1')).toBe(true);

      manager.endStream('session-1');

      expect(mockDuplexStream.end).toHaveBeenCalled();
      expect(manager.hasActiveStream('session-1')).toBe(false);
    });

    it('should do nothing for non-existent session', () => {
      // Should not throw
      manager.endStream('non-existent');
    });
  });

  describe('generateTTS', () => {
    it('should call createTTSStream with the request', () => {
      const request = {
        text: 'Hello',
        voiceId: 'default',
        sessionId: 'session-1',
        questionId: 'question-1',
        ttsStartMs: 0,
      };

      manager.generateTTS(request, {
        onTTSAudio: jest.fn(),
        onError: jest.fn(),
        onEnd: jest.fn(),
      });

      expect(grpcClientService.createTTSStream).toHaveBeenCalledWith(request);
    });

    it('should forward TTS audio chunks to onTTSAudio callback', () => {
      const onTTSAudio = jest.fn();
      const request = {
        text: 'Hello',
        voiceId: 'default',
        sessionId: 'session-1',
        questionId: 'question-1',
        ttsStartMs: 0,
      };

      manager.generateTTS(request, {
        onTTSAudio,
        onError: jest.fn(),
        onEnd: jest.fn(),
      });

      const audioData = new Uint8Array([0x10, 0x20, 0x30]);
      mockTTSStream.emit('data', {
        data: audioData,
        sessionId: 'session-1',
        sequenceNumber: 1,
        isFinal: false,
      });

      expect(onTTSAudio).toHaveBeenCalledWith(Buffer.from(audioData));
    });

    it('should call onError when TTS stream errors', () => {
      const onError = jest.fn();
      const request = {
        text: 'Hello',
        voiceId: 'default',
        sessionId: 'session-1',
        questionId: 'question-1',
        ttsStartMs: 0,
      };

      manager.generateTTS(request, {
        onTTSAudio: jest.fn(),
        onError,
        onEnd: jest.fn(),
      });

      const error = new Error('TTS failed');
      mockTTSStream.emit('error', error);

      expect(onError).toHaveBeenCalledWith(error);
    });

    it('should call onEnd when TTS stream completes', () => {
      const onEnd = jest.fn();
      const request = {
        text: 'Hello',
        voiceId: 'default',
        sessionId: 'session-1',
        questionId: 'question-1',
        ttsStartMs: 0,
      };

      manager.generateTTS(request, {
        onTTSAudio: jest.fn(),
        onError: jest.fn(),
        onEnd,
      });

      mockTTSStream.emit('end');

      expect(onEnd).toHaveBeenCalled();
    });
  });

  describe('destroyAll', () => {
    it('should end all active streams', () => {
      // Need separate mock streams for different sessions
      const stream2 = createMockDuplexStream();
      (grpcClientService.createAudioStream as jest.Mock)
        .mockReturnValueOnce(mockDuplexStream)
        .mockReturnValueOnce(stream2);

      manager.getOrCreateStream('session-1', mockCallbacks);
      manager.getOrCreateStream('session-2', mockCallbacks);

      manager.destroyAll();

      expect(mockDuplexStream.end).toHaveBeenCalled();
      expect(stream2.end).toHaveBeenCalled();
      expect(manager.hasActiveStream('session-1')).toBe(false);
      expect(manager.hasActiveStream('session-2')).toBe(false);
    });
  });
});
