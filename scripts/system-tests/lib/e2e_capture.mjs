/**
 * Page event capture for the browser e2e: console / pageerror / socket.io
 * websocket frames feed the per-run result `R` and the live event state `ev`.
 */

import { sleep, truncate } from './e2e_config.mjs';

// ---------------------------------------------------------------- socket.io frame parsing
export function parseSio(payload) {
  if (typeof payload !== 'string') return { binary: true, bytes: payload?.length ?? 0 };
  const m = payload.match(/^4([0-6])(?:(\d+)-)?(\/[^,[]*,)?(\d+)?([\s\S]*)$/);
  if (!m) return { raw: payload.slice(0, 40) };
  const type = m[1];
  if (type !== '2' && type !== '5' && type !== '3') return { sioType: type };
  try {
    const arr = JSON.parse(m[5]);
    if (type === '3') return { ack: true, data: arr };
    return { event: arr[0], data: arr[1], hasBinary: type === '5' };
  } catch { return { raw: payload.slice(0, 80) }; }
}

/** Attach console / pageerror / websocket listeners; mutates R and ev. */
export function attachCapture(page, { R, ev, rel, step }) {
  page.on('console', async (msg) => {
    const text = msg.text();
    const entry = { t: rel(), type: msg.type(), text: truncate(text, 500) };
    if (text.includes('[TTS Web Audio] stream completed')) {
      let obj = null;
      try { obj = await msg.args()[1]?.jsonValue(); } catch {}
      if (!obj) { const m = text.match(/\{[\s\S]*\}/); if (m) { try { obj = JSON.parse(m[0].replace(/(\w+):/g, '"$1":')); } catch {} } }
      R.ttsStreams.push({ t: rel(), ...(obj || { raw: text }) });
      entry.parsed = obj;
    }
    if (msg.type() === 'error' || msg.type() === 'warning' || text.includes('TTS') || text.includes('[') ) R.console.push(entry);
  });
  page.on('pageerror', (err) => { R.pageErrors.push({ t: rel(), message: err.message, stack: truncate(err.stack, 800) }); step('PAGEERROR', { message: err.message }); });
  page.on('websocket', (ws) => {
    const s = { url: ws.url(), openedAt: rel(), events: {}, sent: {}, binaryIn: 0, binaryInBytes: 0, closedAt: null };
    R.sockets.push(s);
    ws.on('close', () => { s.closedAt = rel(); });
    ws.on('framereceived', ({ payload }) => {
      const p = parseSio(payload);
      if (p.binary) {
        s.binaryIn++; s.binaryInBytes += p.bytes;
        const q = ev.questions[ev.questions.length - 1];
        if (q && !ev.firstAudioAfterQ.has(q.turnId)) ev.firstAudioAfterQ.set(q.turnId, rel());
        return;
      }
      if (!p.event) return;
      s.events[p.event] = (s.events[p.event] || 0) + 1;
      const d = p.data || {};
      if (p.event === 'session:question') {
        const q = { t: rel(), turnId: d.turnId, questionId: d.questionId, topic: d.topic, index: d.questionIndex ?? d.index, text: truncate(d.questionText || d.text, 160) };
        ev.questions.push(q); R.questions.push(q);
        step('ws session:question', { topic: q.topic, index: q.index, text: q.text });
      } else if (p.event === 'transcript:final') {
        const tr = { t: rel(), text: truncate(d.text ?? d.transcript ?? d, 200) };
        ev.transcriptsFinal.push(tr); R.transcripts.push({ kind: 'final', ...tr });
        step('ws transcript:final', { text: tr.text });
      } else if (p.event === 'transcript:partial') {
        ev.partials++; ev.lastPartialAt = rel();
        if (ev.partials <= 3 || ev.partials % 10 === 0) R.transcripts.push({ kind: 'partial', t: rel(), text: truncate(d.text ?? d, 120) });
      } else if (p.event === 'session:complete') { ev.complete = rel(); step('ws session:complete', d); }
      else if (p.event === 'session:concluding') { ev.concluding = rel(); step('ws session:concluding'); }
      else if (/error|fail|interrupt|paused/i.test(p.event)) { step(`ws ${p.event}`, d); R.notes.push(`ws ${p.event}: ${truncate(d, 200)}`); }
    });
    ws.on('framesent', ({ payload }) => {
      const p = parseSio(payload);
      if (p.binary) return;
      if (p.event) s.sent[p.event] = (s.sent[p.event] || 0) + 1;
    });
  });
}
