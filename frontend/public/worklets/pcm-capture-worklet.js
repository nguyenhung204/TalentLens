/* eslint-disable */
/**
 * PCM capture AudioWorklet (round 4 contract P1).
 *
 * Input: mono float audio at the AudioContext rate (44.1 / 48 kHz, sometimes
 * other rates with Bluetooth routes). Output: little-endian int16 mono frames
 * at 16 kHz posted to the main thread as transferable ArrayBuffers.
 *
 * Resampling is a windowed-sinc interpolator evaluated at fractional input
 * positions: the kernel's cutoff (0.45 x target rate) is the anti-alias
 * low-pass, and evaluating it at arbitrary positions handles non-integer
 * ratios such as 44.1k -> 16k. Weights are normalised per output sample so the
 * DC/passband gain is exactly 1.
 *
 * This file is plain JS served from /public so `audioWorklet.addModule` can
 * load it under `script-src 'self'`. The DSP classes are also exported through
 * `module.exports` (absent in the worklet scope) for unit tests.
 */

var CUTOFF_RATIO = 0.45;
var ZERO_CROSSINGS = 8;
var TABLE_RESOLUTION = 512;

function blackman(x) {
  // x in [-1, 1]
  var n = (x + 1) / 2;
  return 0.42 - 0.5 * Math.cos(2 * Math.PI * n) + 0.08 * Math.cos(4 * Math.PI * n);
}

/** Streaming fractional resampler with built-in anti-alias filter. */
function StreamingResampler(inRate, outRate) {
  this.inRate = inRate;
  this.outRate = outRate;
  this.step = inRate / outRate;
  // Cutoff in cycles per input sample; never above the input Nyquist.
  var cutoff = Math.min(0.5, (CUTOFF_RATIO * outRate) / inRate);
  this.cutoff = cutoff;
  // Kernel half-width in input samples: ZERO_CROSSINGS lobes of the cutoff.
  this.half = Math.max(2, Math.ceil(ZERO_CROSSINGS / (2 * cutoff)));
  var size = this.half * TABLE_RESOLUTION + 2;
  var table = new Float32Array(size);
  for (var i = 0; i < size; i++) {
    var d = i / TABLE_RESOLUTION;
    var arg = 2 * cutoff * d;
    var sinc = d === 0 ? 1 : Math.sin(Math.PI * arg) / (Math.PI * arg);
    var w = d >= this.half ? 0 : blackman(d / this.half);
    table[i] = sinc * w;
  }
  this.table = table;
  // Pre-pad with `half` zeros so the first output is centred on input[0].
  this.buffer = new Float32Array(Math.max(4096, this.half * 4));
  this.length = this.half;
  this.pos = this.half;
}

StreamingResampler.prototype.kernel = function (distance) {
  var d = distance < 0 ? -distance : distance;
  if (d >= this.half) return 0;
  var idx = d * TABLE_RESOLUTION;
  var i0 = idx | 0;
  var frac = idx - i0;
  return this.table[i0] + (this.table[i0 + 1] - this.table[i0]) * frac;
};

StreamingResampler.prototype.append = function (input) {
  var needed = this.length + input.length;
  if (needed > this.buffer.length) {
    var grown = new Float32Array(Math.max(needed, this.buffer.length * 2));
    grown.set(this.buffer.subarray(0, this.length));
    this.buffer = grown;
  }
  this.buffer.set(input, this.length);
  this.length = needed;
};

/** Feed input samples; returns the resampled output available so far. */
StreamingResampler.prototype.process = function (input) {
  this.append(input);
  var out = [];
  var half = this.half;
  var buf = this.buffer;
  while (this.pos + half < this.length) {
    var center = this.pos;
    var start = Math.ceil(center - half);
    var end = Math.floor(center + half);
    var acc = 0;
    var norm = 0;
    for (var k = start; k <= end; k++) {
      var w = this.kernel(center - k);
      acc += buf[k] * w;
      norm += w;
    }
    out.push(norm !== 0 ? acc / norm : 0);
    this.pos += this.step;
  }
  // Drop input no future output can reach.
  var keepFrom = Math.max(0, Math.floor(this.pos - half) - 1);
  if (keepFrom > 0) {
    buf.copyWithin(0, keepFrom, this.length);
    this.length -= keepFrom;
    this.pos -= keepFrom;
  }
  return Float32Array.from(out);
};

StreamingResampler.prototype.reset = function () {
  this.buffer.fill(0, 0, this.half);
  this.length = this.half;
  this.pos = this.half;
};

/** Float [-1, 1] -> int16 with clamping (asymmetric full scale). */
function floatToInt16(sample) {
  var s = sample > 1 ? 1 : sample < -1 ? -1 : sample;
  return s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
}

/** Collects resampled floats into fixed-size little-endian int16 frames. */
function PcmFramer(frameSamples) {
  this.frameSamples = frameSamples;
  this.current = new ArrayBuffer(frameSamples * 2);
  this.view = new DataView(this.current);
  this.filled = 0;
}

/** Returns the completed frames (ArrayBuffer[]). */
PcmFramer.prototype.push = function (samples) {
  var frames = [];
  for (var i = 0; i < samples.length; i++) {
    this.view.setInt16(this.filled * 2, floatToInt16(samples[i]), true);
    this.filled++;
    if (this.filled === this.frameSamples) {
      frames.push(this.current);
      this.current = new ArrayBuffer(this.frameSamples * 2);
      this.view = new DataView(this.current);
      this.filled = 0;
    }
  }
  return frames;
};

PcmFramer.prototype.reset = function () {
  this.filled = 0;
};

// One render quantum. Firefox hands a processor 0 channels while its source
// is digitally silent (e.g. a muted or idle track); treat that as silence so
// audio time keeps flowing and the server can still detect end of speech.
var RENDER_QUANTUM = 128;
var SILENT_QUANTUM = new Float32Array(RENDER_QUANTUM);

function monoFromInput(input) {
  var channel = input && input[0];
  if (!channel || channel.length === 0) return SILENT_QUANTUM;
  if (input.length === 1) return channel;
  var mono = new Float32Array(channel.length);
  for (var c = 0; c < input.length; c++) {
    var data = input[c];
    for (var i = 0; i < data.length; i++) mono[i] += data[i] / input.length;
  }
  return mono;
}

if (typeof registerProcessor === 'function' && typeof AudioWorkletProcessor === 'function') {
  class PcmCaptureProcessor extends AudioWorkletProcessor {
    constructor(options) {
      super();
      var opts = (options && options.processorOptions) || {};
      var targetRate = opts.targetRate || 16000;
      var frameMs = opts.frameMs || 160;
      // `sampleRate` is a global of AudioWorkletGlobalScope.
      this.resampler = new StreamingResampler(sampleRate, targetRate);
      this.framer = new PcmFramer(Math.round((targetRate * frameMs) / 1000));
      this.stopped = false;
      var self = this;
      this.port.onmessage = function (event) {
        var type = event.data && event.data.type;
        if (type === 'reset') {
          self.resampler.reset();
          self.framer.reset();
        } else if (type === 'stop') {
          self.stopped = true;
        }
      };
    }

    process(inputs) {
      if (this.stopped) return false;
      var frames = this.framer.push(this.resampler.process(monoFromInput(inputs[0])));
      for (var f = 0; f < frames.length; f++) {
        this.port.postMessage(frames[f], [frames[f]]);
      }
      return true;
    }
  }
  registerProcessor('pcm-capture', PcmCaptureProcessor);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    StreamingResampler: StreamingResampler,
    PcmFramer: PcmFramer,
    floatToInt16: floatToInt16,
    monoFromInput: monoFromInput,
  };
}
