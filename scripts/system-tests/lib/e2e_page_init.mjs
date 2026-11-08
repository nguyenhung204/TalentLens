/**
 * Page init script for the browser e2e: hooks AudioContext to record the rate
 * actually used and optionally injects a fake mic / camera / screen.
 * Passed to context.addInitScript, so it must stay self-contained (no closures).
 */

export function e2eInit(arg) {
  const w = window;
  if (w.__e2e) { Object.assign(w.__e2eCfg, arg.cfg || {}); return; }
  w.__e2eCfg = Object.assign({ injectMic: false, shimCamera: false, shimDisplay: false }, arg.cfg || {});
  const E = (w.__e2e = { audioContexts: [], gum: [], gdm: [], speakCalls: 0, errors: [] });
  const OrigAC = w.AudioContext || w.webkitAudioContext;
  if (OrigAC) {
    const Hooked = new Proxy(OrigAC, {
      construct(target, args, newTarget) {
        const ctx = Reflect.construct(target, args, newTarget === Hooked ? target : newTarget);
        let stack = '';
        try { stack = (new Error().stack || '').split('\n').slice(2, 5).map((s) => s.trim()).join(' | '); } catch {}
        E.audioContexts.push({ options: args[0] === undefined ? null : args[0], sampleRate: ctx.sampleRate, state: ctx.state, at: Math.round(performance.now()), stack });
        return ctx;
      },
    });
    if (w.AudioContext) w.AudioContext = Hooked;
    if (w.webkitAudioContext) w.webkitAudioContext = Hooked;
  }
  // Fake mic: decode PCM16 fixture once; play it into a MediaStreamDestination on demand.
  let mic = null;
  function ensureMic() {
    if (mic) return mic;
    const bin = atob(arg.pcmB64);
    const n = bin.length >> 1;
    const ctx = new OrigAC();
    const buf = ctx.createBuffer(1, n, 16000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) {
      let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
      if (v & 0x8000) v -= 0x10000;
      ch[i] = v / 32768;
    }
    const dest = ctx.createMediaStreamDestination();
    // Keep the graph clocked with an inaudible constant so the track is live.
    const keep = ctx.createConstantSource ? ctx.createConstantSource() : null;
    if (keep) { const g = ctx.createGain(); g.gain.value = 0; keep.connect(g).connect(dest); keep.start(); }
    mic = { ctx, buf, dest };
    return mic;
  }
  w.__e2eSpeak = async () => {
    const m = ensureMic();
    try { await m.ctx.resume(); } catch {}
    const src = m.ctx.createBufferSource();
    src.buffer = m.buf; src.connect(m.dest); src.start();
    E.speakCalls++;
    return { durationSec: m.buf.duration, ctxState: m.ctx.state, ctxRate: m.ctx.sampleRate };
  };
  function canvasTrack(label, monitor) {
    const c = document.createElement('canvas'); c.width = 640; c.height = 360;
    const g = c.getContext('2d'); let f = 0;
    const draw = () => { g.fillStyle = `hsl(${(f++ * 3) % 360},60%,40%)`; g.fillRect(0, 0, 640, 360); g.fillStyle = '#fff'; g.font = '32px sans-serif'; g.fillText(`${label} ${f}`, 20, 60); };
    draw(); setInterval(draw, 100);
    const t = c.captureStream(10).getVideoTracks()[0];
    if (monitor) { const gs = t.getSettings.bind(t); t.getSettings = () => Object.assign({}, gs(), { displaySurface: 'monitor' }); }
    return t;
  }
  let md = navigator.mediaDevices;
  if (!md) { md = {}; try { Object.defineProperty(navigator, 'mediaDevices', { value: md, configurable: true }); } catch {} E.errors.push('navigator.mediaDevices missing; stubbed'); }
  const origGUM = md.getUserMedia ? md.getUserMedia.bind(md) : null;
  const origGDM = md.getDisplayMedia ? md.getDisplayMedia.bind(md) : null;
  const origEnum = md.enumerateDevices ? md.enumerateDevices.bind(md) : null;
  E.native = { getUserMedia: !!origGUM, getDisplayMedia: !!origGDM, enumerateDevices: !!origEnum, MediaRecorder: typeof MediaRecorder !== 'undefined' };
  E.liveAudio = [];
  w.__e2eMute = () => { w.__e2eMuted = true; E.liveAudio.forEach((t) => { t.enabled = false; }); };
  md.getUserMedia = async (c) => {
    const cfg = w.__e2eCfg;
    const rec = { c: JSON.stringify(c), at: Math.round(performance.now()), path: 'native' };
    E.gum.push(rec);
    if (!cfg.injectMic && !cfg.shimCamera && origGUM) {
      const s = await origGUM(c);
      // Idle scenario: once muted, every later mic stream stays silent too.
      for (const t of s.getAudioTracks()) { E.liveAudio.push(t); if (w.__e2eMuted) t.enabled = false; }
      return s;
    }
    const tracks = [];
    if (c && c.video) {
      if (cfg.shimCamera || !origGUM) { tracks.push(canvasTrack('camera', false)); rec.video = 'shim'; }
      else { const s = await origGUM({ video: c.video }); tracks.push(...s.getVideoTracks()); rec.video = 'native'; }
    }
    if (c && c.audio) {
      if (cfg.injectMic) { const m = ensureMic(); try { await m.ctx.resume(); } catch {} tracks.push(m.dest.stream.getAudioTracks()[0].clone()); rec.audio = 'injected'; }
      else { const s = await origGUM({ audio: c.audio }); tracks.push(...s.getAudioTracks()); rec.audio = 'native'; }
    }
    rec.path = 'wrapped';
    return new MediaStream(tracks);
  };
  md.getDisplayMedia = async (c) => {
    const rec = { at: Math.round(performance.now()) };
    E.gdm.push(rec);
    if (!w.__e2eCfg.shimDisplay && origGDM) {
      try { const s = await origGDM(c); const tr = s.getVideoTracks()[0]; rec.path = 'native'; rec.surface = tr && tr.getSettings ? tr.getSettings().displaySurface : null; return s; }
      catch (e) { rec.path = 'native-error'; rec.error = `${e.name}: ${e.message}`; throw e; }
    }
    rec.path = 'shim';
    return new MediaStream([canvasTrack('screen', true)]);
  };
  md.enumerateDevices = async () => {
    const real = origEnum ? await origEnum().catch(() => []) : [];
    if (!w.__e2eCfg.injectMic && real.length) return real;
    const out = real.filter((d) => d.kind !== 'audioinput');
    out.push({ deviceId: 'e2e-mic', groupId: 'e2e', kind: 'audioinput', label: 'E2E injected mic', toJSON() { return this; } });
    if (!out.some((d) => d.kind === 'videoinput')) out.push({ deviceId: 'e2e-cam', groupId: 'e2e', kind: 'videoinput', label: 'E2E cam', toJSON() { return this; } });
    return out;
  };
  // Opt-in (--ff-recorder-workaround): hide codec-pinned webm types so the app's
  // pickRecorderMimeType() falls through to plain 'video/webm'. Lets Firefox get
  // past the camera MediaRecorder bug to measure the rest of the flow.
  if (w.__e2eCfg.recorderWorkaround && typeof MediaRecorder !== 'undefined') {
    const origIts = MediaRecorder.isTypeSupported.bind(MediaRecorder);
    MediaRecorder.isTypeSupported = (m) => (/^video\/webm;codecs=vp[89]$/.test(m) ? false : origIts(m));
  }
  // Wrap MediaRecorder.start to record failures the app swallows into a toast.
  if (typeof MediaRecorder !== 'undefined') {
    const origStart = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function (...a) {
      try { return origStart.apply(this, a); }
      catch (e) { E.errors.push(`MediaRecorder.start(${this.mimeType}): ${e.name}: ${e.message}`); throw e; }
    };
  }
  // UI locale is set by e2e_run from E2E_LANG (an 'en' override here used to
  // win, so the vi run looked for Vietnamese labels on an English UI).
}
