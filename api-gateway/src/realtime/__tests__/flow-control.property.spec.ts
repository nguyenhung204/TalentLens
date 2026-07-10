import * as fc from 'fast-check';
import {
  AudioFlowController,
  FlowState,
  AudioFlowCallbacks,
  MAX_BUFFER_SIZE,
} from '../audio-flow-controller';

/**
 * Property 9: Audio Flow Control State Machine
 *
 * For any sequence of flow control signals (READY/WAIT) received from the AI Service,
 * the Realtime Gateway SHALL forward audio chunks to the AI Service only when the
 * current state is READY. When a WAIT signal is received, all incoming audio chunks
 * SHALL be buffered locally without forwarding until a subsequent READY signal
 * transitions the state back.
 *
 * **Validates: Requirements 5.8, 5.9**
 */
describe('Property 9: Audio Flow Control State Machine', () => {
  // --- Custom Arbitraries ---

  /** Signal type arbitrary */
  const flowSignalArb = fc.constantFrom(FlowState.READY, FlowState.WAIT);

  /**
   * Custom Arbitrary for audio chunks with realistic sizes.
   * Real audio chunks are typically 320 bytes (20ms of 16-bit 8kHz audio)
   * to 3840 bytes (20ms of 16-bit 48kHz stereo audio).
   */
  const audioChunkArb = fc
    .integer({ min: 160, max: 4096 })
    .map((size) => Buffer.alloc(size, 0xab));

  /**
   * Represents an action in a signal/chunk sequence.
   * Models realistic timing: signals and chunks interleaved.
   */
  type FlowAction =
    | { type: 'signal'; signal: FlowState }
    | { type: 'chunk'; data: Buffer };

  /** Arbitrary for a single flow action */
  const flowActionArb: fc.Arbitrary<FlowAction> = fc.oneof(
    { weight: 3, arbitrary: audioChunkArb.map((data) => ({ type: 'chunk' as const, data })) },
    { weight: 1, arbitrary: flowSignalArb.map((signal) => ({ type: 'signal' as const, signal })) },
  );

  /**
   * Generates a sequence of interleaved signals and chunks that models
   * realistic timing patterns:
   * - Chunks are more frequent than signals (3:1 ratio)
   * - Sequence length bounded for test speed
   */
  const flowActionSequenceArb = fc.array(flowActionArb, { minLength: 1, maxLength: 50 });

  /**
   * Generates sequences that always start with a specific signal, useful
   * for testing known initial conditions.
   */
  const sequenceStartingWith = (initialSignal: FlowState) =>
    fc.tuple(
      fc.constant({ type: 'signal' as const, signal: initialSignal }),
      flowActionSequenceArb,
    ).map(([first, rest]) => [first, ...rest]);

  // --- Test helpers ---

  function createController(): {
    controller: AudioFlowController;
    forwarded: Buffer[];
    dataLossEvents: number[];
    disconnects: number;
  } {
    const forwarded: Buffer[] = [];
    const dataLossEvents: number[] = [];
    let disconnects = 0;

    const callbacks: AudioFlowCallbacks = {
      onForward: (chunk) => forwarded.push(chunk),
      onDataLoss: (droppedBytes) => dataLossEvents.push(droppedBytes),
      onInactivityDisconnect: () => { disconnects++; },
    };

    const controller = new AudioFlowController('test-session', callbacks);
    return { controller, forwarded, dataLossEvents, disconnects };
  }

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('Chunks in READY state SHALL be forwarded immediately', () => {
    it('should forward all chunks when state remains READY throughout', () => {
      fc.assert(
        fc.property(
          fc.array(audioChunkArb, { minLength: 1, maxLength: 30 }),
          (chunks) => {
            const { controller, forwarded } = createController();

            // State starts as READY by default
            expect(controller.getState()).toBe(FlowState.READY);

            for (const chunk of chunks) {
              controller.handleChunk(chunk);
            }

            // PROPERTY: All chunks forwarded when READY
            expect(forwarded.length).toBe(chunks.length);
            for (let i = 0; i < chunks.length; i++) {
              expect(forwarded[i]).toBe(chunks[i]);
            }

            // PROPERTY: Nothing buffered
            expect(controller.getBufferSize()).toBe(0);
            expect(controller.getBufferedChunkCount()).toBe(0);

            controller.dispose();
          },
        ),
        { numRuns: 100 },
      );
    });

    it('should forward chunks immediately after an explicit READY signal', () => {
      fc.assert(
        fc.property(
          fc.array(audioChunkArb, { minLength: 1, maxLength: 20 }),
          (chunks) => {
            const { controller, forwarded } = createController();

            // Explicitly set READY (redundant but verifying signal handling)
            controller.handleFlowSignal(FlowState.READY);
            expect(controller.getState()).toBe(FlowState.READY);

            for (const chunk of chunks) {
              controller.handleChunk(chunk);
            }

            // PROPERTY: All chunks forwarded
            expect(forwarded.length).toBe(chunks.length);

            controller.dispose();
          },
        ),
        { numRuns: 50 },
      );
    });
  });

  describe('Chunks in WAIT state SHALL be buffered without forwarding', () => {
    it('should buffer all chunks and forward none when state is WAIT', () => {
      fc.assert(
        fc.property(
          fc.array(audioChunkArb, { minLength: 1, maxLength: 30 }),
          (chunks) => {
            const { controller, forwarded } = createController();

            // Transition to WAIT
            controller.handleFlowSignal(FlowState.WAIT);
            expect(controller.getState()).toBe(FlowState.WAIT);

            for (const chunk of chunks) {
              controller.handleChunk(chunk);
            }

            // PROPERTY: No chunks forwarded while in WAIT state
            expect(forwarded.length).toBe(0);

            // PROPERTY: All chunks are buffered
            const expectedBufferSize = chunks.reduce((sum, c) => sum + c.length, 0);
            expect(controller.getBufferedChunkCount()).toBe(chunks.length);
            expect(controller.getBufferSize()).toBe(expectedBufferSize);

            controller.dispose();
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  describe('Transitioning WAIT → READY SHALL flush buffered chunks', () => {
    it('should forward all buffered chunks in order when READY is received after WAIT', () => {
      fc.assert(
        fc.property(
          fc.array(audioChunkArb, { minLength: 1, maxLength: 30 }),
          (chunks) => {
            const { controller, forwarded } = createController();

            // Transition to WAIT and buffer chunks
            controller.handleFlowSignal(FlowState.WAIT);
            for (const chunk of chunks) {
              controller.handleChunk(chunk);
            }

            expect(forwarded.length).toBe(0);

            // Transition back to READY
            controller.handleFlowSignal(FlowState.READY);

            // PROPERTY: All buffered chunks are flushed (forwarded) in order
            expect(forwarded.length).toBe(chunks.length);
            for (let i = 0; i < chunks.length; i++) {
              expect(forwarded[i]).toBe(chunks[i]);
            }

            // PROPERTY: Buffer is empty after flush
            expect(controller.getBufferSize()).toBe(0);
            expect(controller.getBufferedChunkCount()).toBe(0);

            controller.dispose();
          },
        ),
        { numRuns: 100 },
      );
    });

    it('should resume immediate forwarding for new chunks after flush', () => {
      fc.assert(
        fc.property(
          fc.array(audioChunkArb, { minLength: 1, maxLength: 10 }),
          fc.array(audioChunkArb, { minLength: 1, maxLength: 10 }),
          (bufferedChunks, newChunks) => {
            const { controller, forwarded } = createController();

            // Buffer some chunks in WAIT state
            controller.handleFlowSignal(FlowState.WAIT);
            for (const chunk of bufferedChunks) {
              controller.handleChunk(chunk);
            }

            // Transition to READY (flushes buffer)
            controller.handleFlowSignal(FlowState.READY);
            const flushedCount = forwarded.length;
            expect(flushedCount).toBe(bufferedChunks.length);

            // Send new chunks which should be forwarded immediately
            for (const chunk of newChunks) {
              controller.handleChunk(chunk);
            }

            // PROPERTY: new chunks after READY are forwarded immediately
            expect(forwarded.length).toBe(bufferedChunks.length + newChunks.length);

            // PROPERTY: order preserved - buffered first, then new
            for (let i = 0; i < bufferedChunks.length; i++) {
              expect(forwarded[i]).toBe(bufferedChunks[i]);
            }
            for (let i = 0; i < newChunks.length; i++) {
              expect(forwarded[bufferedChunks.length + i]).toBe(newChunks[i]);
            }

            controller.dispose();
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  describe('Arbitrary signal sequences SHALL maintain correct state machine behavior', () => {
    it('should correctly forward/buffer based on current state for any interleaved sequence', () => {
      fc.assert(
        fc.property(
          flowActionSequenceArb,
          (actions) => {
            const { controller, forwarded } = createController();

            let expectedForwardedCount = 0;
            let currentState = FlowState.READY; // initial state
            let bufferedChunks: Buffer[] = [];

            for (const action of actions) {
              if (action.type === 'signal') {
                const previousState = currentState;
                currentState = action.signal;
                controller.handleFlowSignal(action.signal);

                // When transitioning WAIT → READY, all buffered chunks flush
                if (previousState === FlowState.WAIT && action.signal === FlowState.READY) {
                  expectedForwardedCount += bufferedChunks.length;
                  bufferedChunks = [];
                }
              } else {
                controller.handleChunk(action.data);

                if (currentState === FlowState.READY) {
                  expectedForwardedCount++;
                } else {
                  // Only track non-overflow buffered chunks
                  bufferedChunks.push(action.data);
                }
              }
            }

            // PROPERTY: forwarded count matches expected based on state machine transitions
            // (Note: buffer overflow may cause discrepancies for very large sequences,
            //  but with our bounded chunk sizes and sequence length, overflow shouldn't occur)
            expect(forwarded.length).toBe(expectedForwardedCount);

            // PROPERTY: final state matches the last signal received
            expect(controller.getState()).toBe(currentState);

            controller.dispose();
          },
        ),
        { numRuns: 200 },
      );
    });

    it('should never forward chunks while in WAIT state', () => {
      fc.assert(
        fc.property(
          sequenceStartingWith(FlowState.WAIT),
          (actions) => {
            const { controller, forwarded } = createController();

            let currentState = FlowState.READY; // default start
            let forwardedBeforeAction = 0;

            for (const action of actions) {
              if (action.type === 'signal') {
                const prevState = currentState;
                currentState = action.signal;
                controller.handleFlowSignal(action.signal);

                // Flush happens on WAIT→READY transition, update the count
                if (prevState === FlowState.WAIT && action.signal === FlowState.READY) {
                  forwardedBeforeAction = forwarded.length;
                }
              } else {
                const countBefore = forwarded.length;
                controller.handleChunk(action.data);
                const countAfter = forwarded.length;

                // PROPERTY: If we're in WAIT state, no new chunk should be forwarded
                if (currentState === FlowState.WAIT) {
                  expect(countAfter).toBe(countBefore);
                }
              }
            }

            controller.dispose();
          },
        ),
        { numRuns: 100 },
      );
    });

    it('should always forward chunks while in READY state', () => {
      fc.assert(
        fc.property(
          flowActionSequenceArb,
          (actions) => {
            const { controller, forwarded } = createController();

            let currentState = FlowState.READY;

            for (const action of actions) {
              if (action.type === 'signal') {
                const prevState = currentState;
                currentState = action.signal;
                controller.handleFlowSignal(action.signal);
              } else {
                const countBefore = forwarded.length;
                controller.handleChunk(action.data);
                const countAfter = forwarded.length;

                // PROPERTY: If we're in READY state, chunk must be forwarded (count increases)
                if (currentState === FlowState.READY) {
                  expect(countAfter).toBe(countBefore + 1);
                }
              }
            }

            controller.dispose();
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  describe('Multiple WAIT→READY cycles SHALL preserve correct behavior', () => {
    it('should correctly handle multiple buffer/flush cycles', () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 2, max: 5 }), // number of cycles
          fc.array(audioChunkArb, { minLength: 1, maxLength: 5 }), // chunks per cycle
          (numCycles, chunksPerCycle) => {
            const { controller, forwarded } = createController();

            let totalExpectedForwarded = 0;

            for (let cycle = 0; cycle < numCycles; cycle++) {
              // WAIT phase: buffer chunks
              controller.handleFlowSignal(FlowState.WAIT);
              for (const chunk of chunksPerCycle) {
                controller.handleChunk(chunk);
              }

              // Verify nothing forwarded during WAIT
              expect(forwarded.length).toBe(totalExpectedForwarded);

              // READY phase: flush + forward new chunks
              controller.handleFlowSignal(FlowState.READY);
              totalExpectedForwarded += chunksPerCycle.length;

              // Verify buffer flushed
              expect(forwarded.length).toBe(totalExpectedForwarded);

              // Send more chunks in READY state
              for (const chunk of chunksPerCycle) {
                controller.handleChunk(chunk);
              }
              totalExpectedForwarded += chunksPerCycle.length;
            }

            // PROPERTY: total forwarded matches expected across all cycles
            expect(forwarded.length).toBe(totalExpectedForwarded);

            controller.dispose();
          },
        ),
        { numRuns: 50 },
      );
    });
  });

  describe('Redundant signals SHALL not cause issues', () => {
    it('should handle repeated READY signals without errors or duplicate forwards', () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 2, max: 10 }), // number of consecutive READY signals
          fc.array(audioChunkArb, { minLength: 1, maxLength: 10 }),
          (numReadySignals, chunks) => {
            const { controller, forwarded } = createController();

            // Send multiple READY signals
            for (let i = 0; i < numReadySignals; i++) {
              controller.handleFlowSignal(FlowState.READY);
            }

            // Send chunks
            for (const chunk of chunks) {
              controller.handleChunk(chunk);
            }

            // PROPERTY: redundant READY signals don't cause duplicate forwarding
            expect(forwarded.length).toBe(chunks.length);
            expect(controller.getState()).toBe(FlowState.READY);

            controller.dispose();
          },
        ),
        { numRuns: 50 },
      );
    });

    it('should handle repeated WAIT signals without losing buffered data', () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 2, max: 10 }), // number of consecutive WAIT signals
          fc.array(audioChunkArb, { minLength: 1, maxLength: 10 }),
          (numWaitSignals, chunks) => {
            const { controller, forwarded } = createController();

            // Enter WAIT state
            controller.handleFlowSignal(FlowState.WAIT);

            // Buffer some chunks
            for (const chunk of chunks) {
              controller.handleChunk(chunk);
            }

            // Send more WAIT signals (redundant)
            for (let i = 1; i < numWaitSignals; i++) {
              controller.handleFlowSignal(FlowState.WAIT);
            }

            // PROPERTY: redundant WAIT signals don't discard buffered data
            expect(controller.getBufferedChunkCount()).toBe(chunks.length);
            expect(forwarded.length).toBe(0);

            // Now flush
            controller.handleFlowSignal(FlowState.READY);

            // PROPERTY: all buffered data is still forwarded correctly
            expect(forwarded.length).toBe(chunks.length);

            controller.dispose();
          },
        ),
        { numRuns: 50 },
      );
    });
  });

  describe('State transitions SHALL be deterministic', () => {
    it('should produce the same result for the same input sequence', () => {
      fc.assert(
        fc.property(
          flowActionSequenceArb,
          (actions) => {
            // Run the sequence twice on two independent controllers
            const run = () => {
              const { controller, forwarded } = createController();
              for (const action of actions) {
                if (action.type === 'signal') {
                  controller.handleFlowSignal(action.signal);
                } else {
                  controller.handleChunk(action.data);
                }
              }
              const result = {
                forwardedCount: forwarded.length,
                state: controller.getState(),
                bufferSize: controller.getBufferSize(),
                bufferedCount: controller.getBufferedChunkCount(),
              };
              controller.dispose();
              return result;
            };

            const result1 = run();
            const result2 = run();

            // PROPERTY: deterministic behavior - same inputs yield same outputs
            expect(result1.forwardedCount).toBe(result2.forwardedCount);
            expect(result1.state).toBe(result2.state);
            expect(result1.bufferSize).toBe(result2.bufferSize);
            expect(result1.bufferedCount).toBe(result2.bufferedCount);
          },
        ),
        { numRuns: 100 },
      );
    });
  });
});
