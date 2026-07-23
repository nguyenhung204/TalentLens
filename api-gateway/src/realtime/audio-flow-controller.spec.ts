import {
  AudioFlowController,
  FlowState,
  AudioFlowCallbacks,
  MAX_BUFFER_SIZE,
  INACTIVITY_TIMEOUT_MS,
} from './audio-flow-controller';

describe('AudioFlowController', () => {
  let controller: AudioFlowController;
  let callbacks: jest.Mocked<AudioFlowCallbacks>;

  beforeEach(() => {
    jest.useFakeTimers();
    callbacks = {
      onForward: jest.fn(),
      onDataLoss: jest.fn(),
      onInactivityDisconnect: jest.fn(),
    };
    controller = new AudioFlowController('session-test', callbacks);
  });

  afterEach(() => {
    controller.dispose();
    jest.useRealTimers();
  });

  describe('initial state', () => {
    it('should start in READY state', () => {
      expect(controller.getState()).toBe(FlowState.READY);
    });

    it('should have empty buffer', () => {
      expect(controller.getBufferSize()).toBe(0);
      expect(controller.getBufferedChunkCount()).toBe(0);
    });
  });

  describe('READY state - forwarding', () => {
    it('should forward chunks immediately when in READY state', () => {
      const chunk = Buffer.from('audio-data-1234');
      controller.handleChunk(chunk);

      expect(callbacks.onForward).toHaveBeenCalledWith(chunk);
      expect(callbacks.onForward).toHaveBeenCalledTimes(1);
    });

    it('should forward multiple chunks in order', () => {
      const chunk1 = Buffer.from('chunk-1');
      const chunk2 = Buffer.from('chunk-2');
      const chunk3 = Buffer.from('chunk-3');

      controller.handleChunk(chunk1);
      controller.handleChunk(chunk2);
      controller.handleChunk(chunk3);

      expect(callbacks.onForward).toHaveBeenCalledTimes(3);
      expect(callbacks.onForward).toHaveBeenNthCalledWith(1, chunk1);
      expect(callbacks.onForward).toHaveBeenNthCalledWith(2, chunk2);
      expect(callbacks.onForward).toHaveBeenNthCalledWith(3, chunk3);
    });

    it('should not buffer chunks when in READY state', () => {
      controller.handleChunk(Buffer.from('audio'));
      expect(controller.getBufferSize()).toBe(0);
      expect(controller.getBufferedChunkCount()).toBe(0);
    });
  });

  describe('WAIT state - buffering', () => {
    beforeEach(() => {
      controller.handleFlowSignal(FlowState.WAIT);
    });

    it('should transition to WAIT state on WAIT signal', () => {
      expect(controller.getState()).toBe(FlowState.WAIT);
    });

    it('should buffer chunks instead of forwarding when in WAIT state', () => {
      const chunk = Buffer.from('audio-data');
      controller.handleChunk(chunk);

      expect(callbacks.onForward).not.toHaveBeenCalled();
      expect(controller.getBufferSize()).toBe(chunk.length);
      expect(controller.getBufferedChunkCount()).toBe(1);
    });

    it('should accumulate multiple chunks in the buffer', () => {
      const chunk1 = Buffer.from('chunk-1');
      const chunk2 = Buffer.from('chunk-2');

      controller.handleChunk(chunk1);
      controller.handleChunk(chunk2);

      expect(callbacks.onForward).not.toHaveBeenCalled();
      expect(controller.getBufferSize()).toBe(chunk1.length + chunk2.length);
      expect(controller.getBufferedChunkCount()).toBe(2);
    });
  });

  describe('state transitions', () => {
    it('should flush buffer when transitioning from WAIT to READY', () => {
      controller.handleFlowSignal(FlowState.WAIT);

      const chunk1 = Buffer.from('chunk-1');
      const chunk2 = Buffer.from('chunk-2');
      controller.handleChunk(chunk1);
      controller.handleChunk(chunk2);

      // Transition to READY
      controller.handleFlowSignal(FlowState.READY);

      // Buffered chunks should be forwarded in order
      expect(callbacks.onForward).toHaveBeenCalledTimes(2);
      expect(callbacks.onForward).toHaveBeenNthCalledWith(1, chunk1);
      expect(callbacks.onForward).toHaveBeenNthCalledWith(2, chunk2);
      expect(controller.getBufferSize()).toBe(0);
      expect(controller.getBufferedChunkCount()).toBe(0);
    });

    it('should forward new chunks after WAIT -> READY transition', () => {
      controller.handleFlowSignal(FlowState.WAIT);
      controller.handleChunk(Buffer.from('buffered'));

      controller.handleFlowSignal(FlowState.READY);
      callbacks.onForward.mockClear();

      const newChunk = Buffer.from('new-chunk');
      controller.handleChunk(newChunk);

      expect(callbacks.onForward).toHaveBeenCalledWith(newChunk);
    });

    it('should not flush on READY -> READY (no-op)', () => {
      controller.handleChunk(Buffer.from('direct'));
      callbacks.onForward.mockClear();

      controller.handleFlowSignal(FlowState.READY);

      // No buffered chunks to flush
      expect(callbacks.onForward).not.toHaveBeenCalled();
    });

    it('should handle multiple WAIT -> READY cycles', () => {
      // Cycle 1
      controller.handleFlowSignal(FlowState.WAIT);
      controller.handleChunk(Buffer.from('c1'));
      controller.handleFlowSignal(FlowState.READY);
      expect(callbacks.onForward).toHaveBeenCalledWith(Buffer.from('c1'));

      callbacks.onForward.mockClear();

      // Cycle 2
      controller.handleFlowSignal(FlowState.WAIT);
      controller.handleChunk(Buffer.from('c2'));
      controller.handleChunk(Buffer.from('c3'));
      controller.handleFlowSignal(FlowState.READY);

      expect(callbacks.onForward).toHaveBeenCalledTimes(2);
      expect(callbacks.onForward).toHaveBeenNthCalledWith(1, Buffer.from('c2'));
      expect(callbacks.onForward).toHaveBeenNthCalledWith(2, Buffer.from('c3'));
    });

    it('should handle WAIT -> WAIT (remain in WAIT, no flush)', () => {
      controller.handleFlowSignal(FlowState.WAIT);
      controller.handleChunk(Buffer.from('data'));

      controller.handleFlowSignal(FlowState.WAIT);

      expect(callbacks.onForward).not.toHaveBeenCalled();
      expect(controller.getBufferedChunkCount()).toBe(1);
    });
  });

  describe('buffer overflow management (10MB limit)', () => {
    it('should drop oldest chunks when buffer exceeds 10MB', () => {
      controller.handleFlowSignal(FlowState.WAIT);

      // Fill buffer close to 10MB with 1MB chunks
      const chunkSize = 1024 * 1024; // 1MB
      for (let i = 0; i < 10; i++) {
        controller.handleChunk(Buffer.alloc(chunkSize, i));
      }
      // Buffer is now exactly 10MB

      // Adding one more 1MB chunk should trigger overflow
      controller.handleChunk(Buffer.alloc(chunkSize, 0xff));

      expect(callbacks.onDataLoss).toHaveBeenCalled();
      const droppedBytes = callbacks.onDataLoss.mock.calls[0][0];
      expect(droppedBytes).toBe(chunkSize); // 1MB dropped (oldest chunk)
      expect(controller.getBufferSize()).toBeLessThanOrEqual(MAX_BUFFER_SIZE);
    });

    it('should drop multiple oldest chunks if needed to fit new chunk', () => {
      controller.handleFlowSignal(FlowState.WAIT);

      // Fill buffer to 9MB with 1MB chunks
      const oneMB = 1024 * 1024;
      for (let i = 0; i < 9; i++) {
        controller.handleChunk(Buffer.alloc(oneMB, i));
      }

      // Add a 3MB chunk - should drop 2 oldest chunks (each 1MB) + need room for 3MB
      const threeMB = 3 * 1024 * 1024;
      controller.handleChunk(Buffer.alloc(threeMB, 0xff));

      expect(callbacks.onDataLoss).toHaveBeenCalled();
      const droppedBytes = callbacks.onDataLoss.mock.calls[0][0];
      // We had 9MB + adding 3MB = 12MB > 10MB. Need to drop until 9MB + 3MB - dropped <= 10MB
      // Need to drop at least 2MB (2 chunks of 1MB each)
      expect(droppedBytes).toBeGreaterThanOrEqual(2 * oneMB);
      expect(controller.getBufferSize()).toBeLessThanOrEqual(MAX_BUFFER_SIZE);
    });

    it('should never exceed MAX_BUFFER_SIZE after handling overflow', () => {
      controller.handleFlowSignal(FlowState.WAIT);

      // Fill to capacity
      const oneMB = 1024 * 1024;
      for (let i = 0; i < 10; i++) {
        controller.handleChunk(Buffer.alloc(oneMB));
      }

      // Add more chunks
      for (let i = 0; i < 5; i++) {
        controller.handleChunk(Buffer.alloc(oneMB));
      }

      expect(controller.getBufferSize()).toBeLessThanOrEqual(MAX_BUFFER_SIZE);
    });

    it('should emit data_loss notification with correct dropped bytes', () => {
      controller.handleFlowSignal(FlowState.WAIT);

      // Fill to 10MB
      const chunkSize = 512 * 1024; // 512KB
      const numChunks = Math.floor(MAX_BUFFER_SIZE / chunkSize);
      for (let i = 0; i < numChunks; i++) {
        controller.handleChunk(Buffer.alloc(chunkSize));
      }

      // Now add one more chunk
      controller.handleChunk(Buffer.alloc(chunkSize));

      expect(callbacks.onDataLoss).toHaveBeenCalledTimes(1);
      expect(callbacks.onDataLoss).toHaveBeenCalledWith(chunkSize);
    });

    it('should not emit data_loss when buffer is within limits', () => {
      controller.handleFlowSignal(FlowState.WAIT);

      controller.handleChunk(Buffer.alloc(1024)); // 1KB
      controller.handleChunk(Buffer.alloc(1024)); // 1KB

      expect(callbacks.onDataLoss).not.toHaveBeenCalled();
    });
  });

  describe('inactivity detection (INACTIVITY_TIMEOUT_MS)', () => {
    it('should emit disconnection notification after inactivity timeout', () => {
      controller.startInactivityDetection();

      // Advance time by full inactivity timeout
      jest.advanceTimersByTime(INACTIVITY_TIMEOUT_MS);

      expect(callbacks.onInactivityDisconnect).toHaveBeenCalledTimes(1);
    });

    it('should not emit disconnection before inactivity timeout', () => {
      controller.startInactivityDetection();

      jest.advanceTimersByTime(INACTIVITY_TIMEOUT_MS - 1);

      expect(callbacks.onInactivityDisconnect).not.toHaveBeenCalled();
    });

    it('should reset inactivity timer on each chunk received', () => {
      controller.startInactivityDetection();

      // Advance just under the timeout
      jest.advanceTimersByTime(INACTIVITY_TIMEOUT_MS - 1000);

      // Receive a chunk - should reset the timer
      controller.handleChunk(Buffer.from('audio'));

      // Advance again just under the timeout from last chunk
      jest.advanceTimersByTime(INACTIVITY_TIMEOUT_MS - 1000);

      expect(callbacks.onInactivityDisconnect).not.toHaveBeenCalled();

      // Advance past the remaining window since last chunk
      jest.advanceTimersByTime(1000);

      expect(callbacks.onInactivityDisconnect).toHaveBeenCalledTimes(1);
    });

    it('should track last chunk timestamp', () => {
      const now = Date.now();
      controller.handleChunk(Buffer.from('data'));

      expect(controller.getLastChunkTimestamp()).toBeGreaterThanOrEqual(now);
    });

    it('should not fire inactivity callback after dispose', () => {
      controller.startInactivityDetection();

      controller.dispose();

      jest.advanceTimersByTime(INACTIVITY_TIMEOUT_MS + 1000);

      expect(callbacks.onInactivityDisconnect).not.toHaveBeenCalled();
    });
  });

  describe('dispose', () => {
    it('should clear buffer on dispose', () => {
      controller.handleFlowSignal(FlowState.WAIT);
      controller.handleChunk(Buffer.alloc(1024));

      controller.dispose();

      expect(controller.getBufferSize()).toBe(0);
      expect(controller.getBufferedChunkCount()).toBe(0);
    });

    it('should ignore chunks after dispose', () => {
      controller.dispose();

      controller.handleChunk(Buffer.from('data'));

      expect(callbacks.onForward).not.toHaveBeenCalled();
      expect(controller.getBufferSize()).toBe(0);
    });

    it('should ignore flow signals after dispose', () => {
      controller.handleFlowSignal(FlowState.WAIT);
      controller.handleChunk(Buffer.alloc(1024));

      controller.dispose();
      controller.handleFlowSignal(FlowState.READY);

      // Should not forward the buffered chunk since it was cleared on dispose
      expect(callbacks.onForward).not.toHaveBeenCalled();
    });
  });

  describe('edge cases', () => {
    it('should handle empty buffer flush gracefully', () => {
      controller.handleFlowSignal(FlowState.WAIT);
      // No chunks buffered
      controller.handleFlowSignal(FlowState.READY);

      expect(callbacks.onForward).not.toHaveBeenCalled();
    });

    it('should handle zero-length chunks', () => {
      controller.handleChunk(Buffer.alloc(0));

      expect(callbacks.onForward).toHaveBeenCalledWith(Buffer.alloc(0));
    });

    it('should handle very large single chunk in WAIT state', () => {
      controller.handleFlowSignal(FlowState.WAIT);

      // Add a chunk that is exactly MAX_BUFFER_SIZE
      const maxChunk = Buffer.alloc(MAX_BUFFER_SIZE);
      controller.handleChunk(maxChunk);

      expect(controller.getBufferSize()).toBe(MAX_BUFFER_SIZE);
      expect(callbacks.onDataLoss).not.toHaveBeenCalled();
    });

    it('should handle rapid state transitions', () => {
      controller.handleFlowSignal(FlowState.WAIT);
      controller.handleChunk(Buffer.from('a'));
      controller.handleFlowSignal(FlowState.READY);
      controller.handleFlowSignal(FlowState.WAIT);
      controller.handleChunk(Buffer.from('b'));
      controller.handleFlowSignal(FlowState.READY);

      // First flush: 'a', second flush: 'b'
      expect(callbacks.onForward).toHaveBeenCalledTimes(2);
      expect(callbacks.onForward).toHaveBeenNthCalledWith(1, Buffer.from('a'));
      expect(callbacks.onForward).toHaveBeenNthCalledWith(2, Buffer.from('b'));
    });
  });
});
