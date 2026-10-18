import { PCM_UPLINK_SAMPLE_RATE } from './uplink-format';

/** Served from /public (script-src 'self' covers audioWorklet.addModule). */
export const PCM_WORKLET_URL = '/worklets/pcm-capture-worklet.js';
export const PCM_WORKLET_PROCESSOR = 'pcm-capture';
/** 160 ms → 2560 samples → 5120 bytes per `audio:chunk` (contract: 100–200 ms). */
export const PCM_FRAME_MS = 160;

/** Contexts that already loaded the worklet module. */
const loadedContexts = new WeakMap<BaseAudioContext, Promise<void>>();

/**
 * Load the capture worklet into a context once. Rejects when the browser has
 * no AudioWorklet or the module cannot be fetched/parsed (CSP, 404) — the
 * caller then falls back to the MediaRecorder uplink.
 */
export function ensurePcmWorklet(context: BaseAudioContext): Promise<void> {
  const existing = loadedContexts.get(context);
  if (existing) return existing;
  const worklet = (context as { audioWorklet?: AudioWorklet }).audioWorklet;
  if (!worklet || typeof worklet.addModule !== 'function') {
    return Promise.reject(new Error('AudioWorklet is not supported'));
  }
  const loading = worklet.addModule(PCM_WORKLET_URL);
  loadedContexts.set(context, loading);
  loading.catch(() => loadedContexts.delete(context));
  return loading;
}

export interface PcmCapture {
  /** Drop the partially filled frame (e.g. after a pause or reconnect). */
  reset: () => void;
  /** Disconnect the node; no frame is delivered afterwards. */
  stop: () => void;
}

/**
 * Tap `source` (the post-gate/limiter node) with the PCM worklet. Each
 * completed frame is little-endian int16 mono at 16 kHz. Requires
 * `ensurePcmWorklet(context)` to have resolved.
 */
export function startPcmCapture(
  context: AudioContext,
  source: AudioNode,
  onFrame: (frame: ArrayBuffer) => void,
): PcmCapture {
  const node = new AudioWorkletNode(context, PCM_WORKLET_PROCESSOR, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    channelCount: 1,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
    processorOptions: {
      targetRate: PCM_UPLINK_SAMPLE_RATE,
      frameMs: PCM_FRAME_MS,
    },
  });
  // A muted sink keeps the node pulled by the render graph in every engine.
  const sink = context.createGain();
  sink.gain.value = 0;
  let stopped = false;
  node.port.onmessage = (event: MessageEvent) => {
    if (stopped) return;
    if (event.data instanceof ArrayBuffer && event.data.byteLength > 0) {
      onFrame(event.data);
    }
  };
  source.connect(node);
  node.connect(sink);
  sink.connect(context.destination);

  return {
    reset: () => {
      if (!stopped) node.port.postMessage({ type: 'reset' });
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      node.port.onmessage = null;
      try {
        node.port.postMessage({ type: 'stop' });
        source.disconnect(node);
      } catch {
        // Source already disconnected (gate disposed first).
      }
      try {
        node.disconnect();
        sink.disconnect();
      } catch {
        // Already disconnected.
      }
    },
  };
}
