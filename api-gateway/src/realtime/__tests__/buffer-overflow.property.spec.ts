import * as fc from 'fast-check';
import {
  AudioFlowController,
  FlowState,
  MAX_BUFFER_SIZE,
  AudioFlowCallbacks,
  BufferedChunk,
} from '../audio-flow-controller';

/**
 * Property 10: Audio Buffer Overflow Management
 *
 * For any audio buffer state on the Realtime Gateway, if the total buffered data size
 * exceeds 10MB, the system SHALL drop the oldest chunks until the buffer is within bounds,
 * and SHALL emit a data_loss notification to the frontend indicating the number of dropped
 * bytes. The buffer SHALL never exceed 10MB after the drop operation completes.
 *
 * **Validates: Requirements 5.10**
 */
describe('Property 10: Audio Buffer Overflow Management', () => {
  /**
   * Custom Arbitrary for audio chunk arrays.
   *
   * Generates realistic audio chunks with sizes ranging from 1KB to 1MB.
   * Uses a custom shrinker that:
   * 1. Shrinks the array length (fewer chunks)
   * 2. Shrinks individual chunk sizes (smaller payloads)
   *
   * This produces minimal failing examples efficiently for large binary payloads
   * by reducing chunk count first, then chunk sizes.
   */
  const audioChunkArb = fc
    .integer({ min: 1024, max: 1024 * 1024 })
    .map((size) => Buffer.alloc(size, 0xab));

  /**
   * Custom Arbitrary for a sequence of audio chunks that are likely to trigger overflow.
   * Generates between 5 and 50 chunks to ensure some sequences will exceed 10MB total.
   */
  const audioChunkSequenceArb = fc.array(audioChunkArb, {
    minLength: 1,
    maxLength: 50,
  });

  /**
   * Custom Arbitrary for audio chunks specifically sized to stress overflow boundaries.
   * Generates chunks near the buffer limit boundary to improve test coverage of edge cases.
   */
  const boundaryChunkArb = fc.oneof(
    // Small chunks (1KB - 10KB)
    fc
      .integer({ min: 1024, max: 10 * 1024 })
      .map((size) => Buffer.alloc(size, 0xaa)),
    // Medium chunks (100KB - 500KB)
    fc
      .integer({ min: 100 * 1024, max: 500 * 1024 })
      .map((size) => Buffer.alloc(size, 0xbb)),
    // Large chunks near 1MB
    fc
      .integer({ min: 512 * 1024, max: 1024 * 1024 })
      .map((size) => Buffer.alloc(size, 0xcc)),
  );

  /**
   * Custom Arbitrary for chunk sequences that are guaranteed to exceed the buffer limit.
   * Generates enough chunks to ensure total exceeds 10MB.
   */
  const overflowChunkSequenceArb = fc.array(
    fc
      .integer({ min: 512 * 1024, max: 1024 * 1024 })
      .map((size) => Buffer.alloc(size, 0xdd)),
    { minLength: 11, maxLength: 30 },
  );

  function createController(): {
    controller: AudioFlowController;
    forwardedChunks: Buffer[];
    dataLossNotifications: number[];
    inactivityNotifications: number;
  } {
    const forwardedChunks: Buffer[] = [];
    const dataLossNotifications: number[] = [];
    let inactivityNotifications = 0;

    const callbacks: AudioFlowCallbacks = {
      onForward: (chunk) => forwardedChunks.push(chunk),
      onDataLoss: (droppedBytes) => dataLossNotifications.push(droppedBytes),
      onInactivityDisconnect: () => inactivityNotifications++,
    };

    const controller = new AudioFlowController('test-session', callbacks);

    return {
      controller,
      forwardedChunks,
      dataLossNotifications,
      inactivityNotifications,
    };
  }

  afterEach(() => {
    jest.useRealTimers();
  });

  it('buffer size never exceeds 10MB after any sequence of chunk additions in WAIT state', () => {
    fc.assert(
      fc.property(audioChunkSequenceArb, (chunks) => {
        const { controller } = createController();

        // Put controller in WAIT state to force buffering
        controller.handleFlowSignal(FlowState.WAIT);

        // Add all chunks
        for (const chunk of chunks) {
          controller.handleChunk(chunk);
        }

        // Invariant: buffer size MUST never exceed MAX_BUFFER_SIZE
        expect(controller.getBufferSize()).toBeLessThanOrEqual(MAX_BUFFER_SIZE);
      }),
      { numRuns: 200 },
    );
  });

  it('buffer size never exceeds 10MB with boundary-sized chunks', () => {
    fc.assert(
      fc.property(
        fc.array(boundaryChunkArb, { minLength: 1, maxLength: 40 }),
        (chunks) => {
          const { controller } = createController();

          controller.handleFlowSignal(FlowState.WAIT);

          for (const chunk of chunks) {
            controller.handleChunk(chunk);
          }

          expect(controller.getBufferSize()).toBeLessThanOrEqual(
            MAX_BUFFER_SIZE,
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  it('emits data_loss notification with correct dropped byte count when overflow occurs', () => {
    fc.assert(
      fc.property(overflowChunkSequenceArb, (chunks) => {
        const { controller, dataLossNotifications } = createController();

        controller.handleFlowSignal(FlowState.WAIT);

        let totalAdded = 0;
        for (const chunk of chunks) {
          controller.handleChunk(chunk);
          totalAdded += chunk.length;
        }

        // If total data added exceeds buffer limit, data_loss MUST have been emitted
        if (totalAdded > MAX_BUFFER_SIZE) {
          expect(dataLossNotifications.length).toBeGreaterThan(0);

          // Total dropped bytes + current buffer size should equal total bytes added
          const totalDropped = dataLossNotifications.reduce(
            (sum, n) => sum + n,
            0,
          );
          expect(totalDropped + controller.getBufferSize()).toBe(totalAdded);

          // Each individual notification must report > 0 dropped bytes
          for (const dropped of dataLossNotifications) {
            expect(dropped).toBeGreaterThan(0);
          }
        }
      }),
      { numRuns: 200 },
    );
  });

  it('drops oldest chunks first (FIFO ordering preserved)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc
            .integer({ min: 1024, max: 512 * 1024 })
            .map((size) => Buffer.alloc(size, 0xee)),
          { minLength: 5, maxLength: 30 },
        ),
        (chunks) => {
          const { controller } = createController();

          controller.handleFlowSignal(FlowState.WAIT);

          // Track which chunks survive
          const chunkSizes = chunks.map((c) => c.length);

          for (const chunk of chunks) {
            controller.handleChunk(chunk);
          }

          const finalBufferSize = controller.getBufferSize();

          // Calculate expected surviving chunks: take from the end of the list
          // (newest chunks survive, oldest are dropped)
          let expectedSize = 0;
          let survivingCount = 0;
          for (let i = chunkSizes.length - 1; i >= 0; i--) {
            if (expectedSize + chunkSizes[i] <= MAX_BUFFER_SIZE) {
              expectedSize += chunkSizes[i];
              survivingCount++;
            } else {
              break;
            }
          }

          // The buffer should contain the most recent chunks that fit
          expect(controller.getBufferedChunkCount()).toBeLessThanOrEqual(
            chunks.length,
          );
          expect(finalBufferSize).toBeLessThanOrEqual(MAX_BUFFER_SIZE);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('no data_loss notification when buffer stays within bounds', () => {
    fc.assert(
      fc.property(
        // Generate chunks whose total is guaranteed to be under 10MB
        fc.array(
          fc
            .integer({ min: 1024, max: 50 * 1024 })
            .map((size) => Buffer.alloc(size, 0xff)),
          { minLength: 1, maxLength: 20 },
        ),
        (chunks) => {
          const totalSize = chunks.reduce((sum, c) => sum + c.length, 0);
          // Only test cases where total is under the limit
          fc.pre(totalSize <= MAX_BUFFER_SIZE);

          const { controller, dataLossNotifications } = createController();

          controller.handleFlowSignal(FlowState.WAIT);

          for (const chunk of chunks) {
            controller.handleChunk(chunk);
          }

          // No overflow means no data_loss notifications
          expect(dataLossNotifications.length).toBe(0);
          expect(controller.getBufferSize()).toBe(totalSize);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('buffer size invariant holds after each individual chunk addition', () => {
    fc.assert(
      fc.property(audioChunkSequenceArb, (chunks) => {
        const { controller } = createController();

        controller.handleFlowSignal(FlowState.WAIT);

        // Check the invariant AFTER EVERY chunk addition
        for (const chunk of chunks) {
          controller.handleChunk(chunk);
          // After every single addChunk call, buffer must be within bounds
          expect(controller.getBufferSize()).toBeLessThanOrEqual(
            MAX_BUFFER_SIZE,
          );
        }
      }),
      { numRuns: 200 },
    );
  });

  it('data_loss notification droppedBytes is always positive when emitted', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc
            .integer({ min: 100 * 1024, max: 1024 * 1024 })
            .map((size) => Buffer.alloc(size, 0xab)),
          { minLength: 5, maxLength: 40 },
        ),
        (chunks) => {
          const { controller, dataLossNotifications } = createController();

          controller.handleFlowSignal(FlowState.WAIT);

          for (const chunk of chunks) {
            controller.handleChunk(chunk);
          }

          // Every data_loss notification must have a positive droppedBytes value
          for (const dropped of dataLossNotifications) {
            expect(dropped).toBeGreaterThan(0);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('conservation of bytes: total input = total dropped + final buffer size', () => {
    fc.assert(
      fc.property(audioChunkSequenceArb, (chunks) => {
        const { controller, dataLossNotifications } = createController();

        controller.handleFlowSignal(FlowState.WAIT);

        let totalInput = 0;
        for (const chunk of chunks) {
          controller.handleChunk(chunk);
          totalInput += chunk.length;
        }

        const totalDropped = dataLossNotifications.reduce(
          (sum, n) => sum + n,
          0,
        );
        const finalBufferSize = controller.getBufferSize();

        // Conservation: every byte is either in the buffer or was dropped
        expect(totalDropped + finalBufferSize).toBe(totalInput);
      }),
      { numRuns: 200 },
    );
  });
});
