/**
 * Fake media per engine: PCM->WAV fixture for Chromium's native fake capture,
 * and the launch/context options (+ injected-mic cfg) for each browser.
 *  - chromium: --use-file-for-fake-audio-capture=<wav> (loops) + fake camera.
 *  - firefox:  fake camera stream; mic injected via Web Audio (see e2e_page_init).
 *  - webkit:   injected mic; camera/screen shimmed only if native API fails.
 */

import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { OUT, PCM_FILE, HEADED } from './e2e_config.mjs';

// ---------------------------------------------------------------- audio
export function pcmToWav(pcm, sampleRate = 16000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
export const answerPcm = readFileSync(PCM_FILE);
const silence = (sec) => Buffer.alloc(Math.round(sec * 16000) * 2);
export const WAV_PATH = join(OUT, 'fake_mic_answer.wav');
// Chromium loops the file: 1s lead-in, ~9.7s answer, 8s silence per cycle.
writeFileSync(WAV_PATH, pcmToWav(Buffer.concat([silence(1), answerPcm, silence(8)])));

/** Launch options + page-side cfg for one engine; records micMode/notes on R. */
export function engineOptions(name, R) {
  const launchOpts = { headless: !HEADED };
  const ctxOpts = { viewport: { width: 1280, height: 800 }, locale: 'en-US' };
  const cfg = { injectMic: false, shimCamera: false, shimDisplay: false };
  if (name === 'chromium') {
    launchOpts.args = [
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${WAV_PATH}`, '--autoplay-policy=no-user-gesture-required',
      '--auto-select-desktop-capture-source=Entire screen',
    ];
    R.micMode = 'chromium native fake capture from WAV (looping)';
  } else if (name === 'firefox') {
    launchOpts.firefoxUserPrefs = {
      'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true,
      'media.autoplay.default': 0, 'media.autoplay.blocking_policy': 0,
      'media.getusermedia.screensharing.enabled': true, 'full-screen-api.allow-trusted-requests-only': false,
      'full-screen-api.warning.timeout': 0,
    };
    cfg.injectMic = true;
    R.micMode = 'injected Web Audio mic (fixture PCM, played on demand); camera = firefox fake stream';
    if (process.argv.includes('--ff-recorder-workaround')) {
      cfg.recorderWorkaround = true;
      R.notes.push('HARNESS WORKAROUND: MediaRecorder.isTypeSupported hides video/webm;codecs=vp8|vp9 (app bug bypass)');
    }
  } else {
    cfg.injectMic = true;
    R.micMode = 'injected Web Audio mic (fixture PCM, played on demand)';
  }
  return { launchOpts, ctxOpts, cfg };
}
