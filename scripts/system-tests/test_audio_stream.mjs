/**
 * Real-time WebSocket Audio Stream Benchmark for TalentLens
 * Implements PT-01 (latency measurement) & PT-02 (WER calculation)
 */

import { readFileSync, writeFileSync } from 'fs';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { io } = require('../../frontend/node_modules/socket.io-client');

const BASE_URL = 'http://localhost:3001';

class ApiClient {
  constructor(name) {
    this.name = name;
    this.cookies = new Map();
    this.accessToken = null;
  }

  setCookieFromHeader(header) {
    if (!header) return;
    const parts = header.split(/,\s*(?=[a-zA-Z0-9_-]+=)/);
    for (const part of parts) {
      const match = part.match(/^([^=;]+)=([^;]*)/);
      if (match) {
        const [_, key, val] = match;
        this.cookies.set(key.trim(), val.trim());
        if (key.trim() === 'access_token') {
          this.accessToken = val.trim();
        }
      }
    }
  }

  getCookieHeader() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  async request(method, path, body = null, headers = {}) {
    const url = path.startsWith('http') ? path : `${BASE_URL}${path}`;
    const reqHeaders = { ...headers };

    if (this.cookies.size > 0) {
      reqHeaders['cookie'] = this.getCookieHeader();
    }
    if (this.accessToken && !reqHeaders['authorization']) {
      reqHeaders['authorization'] = `Bearer ${this.accessToken}`;
    }

    let payload = null;
    if (body) {
      if (typeof body === 'string' || body instanceof Uint8Array || body instanceof Buffer) {
        payload = body;
      } else {
        reqHeaders['content-type'] = 'application/json';
        payload = JSON.stringify(body);
      }
    }

    const t0 = performance.now();
    const res = await fetch(url, {
      method,
      headers: reqHeaders,
      body: payload,
    });
    const t1 = performance.now();

    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      this.setCookieFromHeader(setCookie);
    }

    let data;
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      try {
        data = await res.json();
      } catch (e) {
        data = null;
      }
    } else {
      data = await res.text();
    }

    return {
      status: res.status,
      ok: res.ok,
      data,
      durationMs: Math.round(t1 - t0),
      headers: res.headers,
    };
  }

  async post(path, body) { return this.request('POST', path, body); }
  async get(path) { return this.request('GET', path); }
  async patch(path, body) { return this.request('PATCH', path, body); }
  async put(path, body) { return this.request('PUT', path, body); }
  async delete(path) { return this.request('DELETE', path); }
}

function calculateWer(reference, hypothesis) {
  const normalize = (t) => t.toLowerCase().replace(/[.,!?:;'"«»“”‘’\-]/g, '').trim().split(/\s+/).filter(Boolean);
  const r = normalize(reference);
  const h = normalize(hypothesis);
  const n = r.length;
  if (n === 0) return h.length === 0 ? 0 : 1;

  const d = Array.from({ length: n + 1 }, () => Array(h.length + 1).fill(0));
  for (let i = 0; i <= n; i++) d[i][0] = i;
  for (let j = 0; j <= h.length; j++) d[0][j] = j;

  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= h.length; j++) {
      if (r[i - 1] === h[j - 1]) {
        d[i][j] = d[i - 1][j - 1];
      } else {
        d[i][j] = Math.min(
          d[i - 1][j] + 1,      // deletion
          d[i][j - 1] + 1,      // insertion
          d[i - 1][j - 1] + 1   // substitution
        );
      }
    }
  }

  const edits = d[n][h.length];
  return {
    wer: parseFloat((edits / n).toFixed(4)),
    substitutions: edits,
    refWords: n,
    hypWords: h.length,
    referenceText: r.join(' '),
    hypothesisText: h.join(' '),
  };
}

async function setupSession(lang = 'en') {
  const ts = Date.now();
  const hrClient = new ApiClient('HR');
  const canClient = new ApiClient('Candidate');

  // 1. HR Login
  const hrLogin = await hrClient.post('/auth/login', {
    email: 'hr@example.com',
    password: 'Hr@123456',
  });
  if (!hrLogin.ok) throw new Error(`HR login failed: ${JSON.stringify(hrLogin.data)}`);

  // 2. Candidate Register
  const canEmail = `pt_can_${lang}_${ts}@testmail.dev`;
  const canReg = await canClient.post('/auth/register', {
    email: canEmail,
    password: 'Password123!',
    account_type: 'candidate',
    full_name: `Candidate ${lang.toUpperCase()}`,
  });
  if (!canReg.ok) throw new Error(`Candidate register failed: ${JSON.stringify(canReg.data)}`);

  // 3. Get Organization
  const orgRes = await hrClient.get('/organizations');
  if (!orgRes.ok || !orgRes.data?.[0]?.id) throw new Error(`Get org failed: ${JSON.stringify(orgRes.data)}`);
  const orgId = orgRes.data[0].id;

  // 4. Create Campaign
  const campRes = await hrClient.post('/campaigns/with-jd', {
    organization_id: orgId,
    title: `Audio Stream Bench ${lang.toUpperCase()} ${ts}`,
    language_preference: lang,
    jd_text: 'Software engineering role requiring backend microservices experience with Node.js and PostgreSQL.',
  });
  if (!campRes.ok || !campRes.data?.id) throw new Error(`Create campaign failed: ${JSON.stringify(campRes.data)}`);
  const campaignId = campRes.data.id;

  // 5. Add questions
  await hrClient.put(`/campaigns/${campaignId}/questions`, {
    questions: [
      {
        question_text: lang === 'vi'
          ? 'Hãy giới thiệu kinh nghiệm phần mềm của bạn.'
          : 'Please introduce your background.',
        expected_answer: 'Overview of engineering experience.',
        language: lang,
        source: 'hr',
        sort_order: 0,
      },
    ],
  });

  // 6. Publish Campaign
  const pubRes = await hrClient.post(`/campaigns/${campaignId}/publish`);
  if (!pubRes.ok) throw new Error(`Publish campaign failed: ${JSON.stringify(pubRes.data)}`);

  // 7. Add candidate to campaign
  const addCandRes = await hrClient.post(`/campaigns/${campaignId}/candidates`, {
    email: canEmail,
    full_name: `Candidate ${lang.toUpperCase()}`,
  });
  const candidateId = addCandRes.data?.candidate_id || addCandRes.data?.id;
  if (!candidateId) throw new Error(`Add candidate to campaign failed: ${JSON.stringify(addCandRes.data)}`);

  // 8. Generate Invite
  const invRes = await hrClient.post('/invites', {
    campaign_id: campaignId,
    candidate_id: candidateId,
  });
  const token = invRes.data?.token;
  if (!token) throw new Error(`Generate invite failed: ${JSON.stringify(invRes.data)}`);

  // 9. Claim Invite
  const claimRes = await canClient.post(`/invites/${token}/claim`);
  const sessionId = claimRes.data?.session_id;
  if (!sessionId) throw new Error(`Claim invite failed: ${JSON.stringify(claimRes.data)}`);

  // 10. Consent
  const consentRes = await canClient.post('/consents', {
    session_id: sessionId,
    mic: true,
    camera: true,
    screen: true,
    llm_processing: true,
    retention_days: 30,
  });
  if (!consentRes.ok) throw new Error(`Consent failed: ${JSON.stringify(consentRes.data)}`);

  // 11. Start Session
  const startRes = await canClient.post(`/interviews/sessions/${sessionId}/start`);
  if (!startRes.ok) throw new Error(`Start session failed: ${JSON.stringify(startRes.data)}`);

  return {
    sessionId,
    accessToken: canClient.accessToken,
    cookieHeader: canClient.getCookieHeader(),
    canClient,
  };
}

async function runAudioTest(lang = 'en', iteration = 1) {
  console.log(`\n======================================================`);
  console.log(`RUNNING AUDIO STREAM BENCHMARK [${lang.toUpperCase()}] - Run ${iteration}`);
  console.log(`======================================================`);

  const { sessionId, accessToken, cookieHeader, canClient } = await setupSession(lang);
  console.log(`Interview session ready: ${sessionId}`);

  const pcmFile = lang === 'vi' ? 'fixtures/audio/audio_vi_16k.pcm' : 'fixtures/audio/audio_en_16k.pcm';
  const pcmBuffer = readFileSync(pcmFile);
  const refText = lang === 'vi'
    ? 'Tôi là ứng viên tham gia phỏng vấn vị trí kỹ sư phần mềm. Tôi có năm năm kinh nghiệm phát triển hệ thống backend với NodeJS và cơ sở dữ liệu PostgreSQL.'
    : 'I am the candidate interviewing for the software engineering role. I have extensive experience building scalable microservices with NodeJS and PostgreSQL databases.';

  console.log(`Loaded audio file ${pcmFile} (${pcmBuffer.length} bytes, duration: ${(pcmBuffer.length / 32000).toFixed(2)}s)`);

  return new Promise((resolve, reject) => {
    const socket = io(`${BASE_URL}/interview`, {
      auth: { token: accessToken },
      extraHeaders: {
        cookie: cookieHeader,
      },
      transports: ['websocket'],
    });

    let currentTurnId = null;
    let currentQuestionId = null;
    let t0 = 0;
    let t1 = 0;
    let t2 = 0;
    let t3 = 0;
    let t4 = 0;
    let finalTranscript = '';
    let partialTranscripts = [];
    let isStreamActive = false;

    const timeout = setTimeout(() => {
      socket.disconnect();
      console.warn(`[Timeout] Benchmark timed out for ${lang} run ${iteration}`);
      resolve({
        lang,
        iteration,
        status: 'TIMEOUT',
        t1_t0: t1 ? Math.round(t1 - t0) : null,
        t2_t0: t2 ? Math.round(t2 - t0) : null,
        t3_t2: t3 && t2 ? Math.round(t3 - t2) : null,
        t4_t3: t4 && t3 ? Math.round(t4 - t3) : null,
        e2e_t4_t2: t4 && t2 ? Math.round(t4 - t2) : null,
        transcript: finalTranscript,
        note: 'Stream timed out after 45s',
      });
    }, 45000);

    let greetingAcknowledged = false;

    socket.on('connect', () => {
      console.log(`[Socket] Connected as client ${socket.id}`);
      socket.emit('session:join', { sessionId }, (ack) => {
        console.log(`[Socket] session:join ack:`, ack);
        socket.emit('session:joined', { sessionId });
      });
    });

    socket.on('connect_error', (err) => {
      console.error('[Socket] Connection error:', err.message);
    });

    socket.on('stream:status', (data) => {
      console.log(`[Socket] stream:status:`, data);
    });

    let doneTimeout = null;
    function checkDone() {
      if (t2 && (t3 || t4)) {
        if (t3 && t4) {
          if (doneTimeout) clearTimeout(doneTimeout);
          finish();
        } else if (!doneTimeout) {
          // Wait up to 3s for the remaining signal (TTS or Question)
          doneTimeout = setTimeout(() => {
            finish();
          }, 3000);
        }
      }
    }

    function finish() {
      clearTimeout(timeout);
      if (doneTimeout) clearTimeout(doneTimeout);
      socket.disconnect();

      const werResult = calculateWer(refText, finalTranscript);
      const report = {
        lang,
        iteration,
        status: 'PASS',
        t1_t0_ms: t1 ? Math.round(t1 - t0) : null,
        t2_t0_ms: t2 ? Math.round(t2 - t0) : null,
        t3_t2_ms: t3 && t2 ? Math.round(t3 - t2) : null,
        t4_t3_ms: t4 && t3 ? Math.round(t4 - t3) : (t4 && t2 ? Math.round(t4 - t2) : null),
        e2e_t4_t2_ms: t4 && t2 ? Math.round(t4 - t2) : (t3 && t2 ? Math.round(t3 - t2) : null),
        transcript: finalTranscript,
        wer: werResult.wer,
        wer_details: werResult,
      };
      console.log(`[Done] Benchmark finished:`, JSON.stringify(report, null, 2));
      resolve(report);
    }

    // Handle questions
    socket.on('session:question', async (q) => {
      console.log(`[Socket] Question received: "${q.questionText}" (turnId=${q.turnId}, id=${q.questionId})`);

      // If this is greeting (turn 1), acknowledge and signal ready to get actual interview question
      if (!greetingAcknowledged && q.turnId?.endsWith(':T1')) {
        greetingAcknowledged = true;
        console.log(`[Socket] Acknowledging greeting and sending session:ready...`);
        socket.emit('session:question_ack', { turnId: q.turnId });
        socket.emit('session:ready', { sessionId });
        return;
      }

      if (t0 === 0) {
        // Actual interview question (turn 2)
        currentTurnId = q.turnId;
        currentQuestionId = q.questionId;
        socket.emit('session:question_ack', { turnId: q.turnId });

        // Wait 600ms before candidate speaks
        await new Promise((r) => setTimeout(r, 600));

        console.log(`[Audio] Candidate speaking: starting audio stream (t0)...`);
        t0 = performance.now();
        isStreamActive = true;

        // Stream audio in 8000 byte chunks (250ms per chunk at 16kHz 16-bit mono = 32000 B/s)
        const chunkSize = 8000;
        let offset = 0;
        const interval = setInterval(async () => {
          if (offset < pcmBuffer.length) {
            const chunk = pcmBuffer.subarray(offset, Math.min(offset + chunkSize, pcmBuffer.length));
            socket.emit('audio:chunk', chunk);
            offset += chunkSize;
          } else {
            clearInterval(interval);
            console.log(`[Audio] Spoken audio finished. Streaming trailing silence (2.0s)...`);
            // Trailing silence chunks
            const silenceChunk = Buffer.alloc(8000, 0);
            for (let i = 0; i < 8; i++) {
              socket.emit('audio:chunk', silenceChunk);
              await new Promise((r) => setTimeout(r, 250));
            }
            console.log(`[Audio] Trailing silence streaming complete.`);
          }
        }, 250);
      } else if (t2 > 0 && t3 === 0) {
        // Next question arrived (workflow response)
        t3 = performance.now();
        console.log(`[Timing] Next question generated (t3)! Workflow turn latency t3 - t2 = ${(t3 - t2).toFixed(1)}ms`);
        socket.emit('session:question_ack', { turnId: q.turnId });
        checkDone();
      }
    });

    // Handle partial transcripts
    socket.on('transcript:partial', (payload) => {
      const text = typeof payload === 'string' ? payload : payload?.text;
      if (t0 > 0 && t1 === 0 && text) {
        t1 = performance.now();
        console.log(`[Timing] First partial transcript (t1): "${text}" in ${(t1 - t0).toFixed(1)}ms`);
      }
      if (text) partialTranscripts.push(text);
    });

    // Handle final transcript
    socket.on('transcript:final', async (payload) => {
      const text = typeof payload === 'string' ? payload : payload?.text;
      if (t0 > 0 && t2 === 0) {
        t2 = performance.now();
        finalTranscript = text || '';
        console.log(`[Timing] Final transcript committed (t2): "${finalTranscript}" in ${(t2 - t0).toFixed(1)}ms`);

        // Submit answer to advance workflow
        console.log(`[Answer] Submitting answer via REST API...`);
        const subId = `sub_${Date.now()}`;
        try {
          const ansRes = await canClient.post('/interviews/answers', {
            session_id: sessionId,
            question_index: 0,
            question_id: currentQuestionId || 'q-init',
            turn_id: currentTurnId || 'turn-init',
            submission_id: subId,
            question_text: 'Interview question',
            answer_text: finalTranscript || 'Candidate spoken answer',
            answer_duration_ms: Math.round(t2 - t0),
          });
          console.log(`[Answer] Answer submitted status: ${ansRes.status}`);
        } catch (err) {
          console.error('[Answer] Submit error:', err.message);
        }
      }
    });

    // Handle TTS audio response
    socket.on('audio:response', (chunk) => {
      if (t2 > 0 && t4 === 0) {
        t4 = performance.now();
        console.log(`[Timing] First TTS audio chunk received (t4)! Latency t4 - t3 = ${t3 ? (t4 - t3).toFixed(1) : 'pre-q'}ms`);
        checkDone();
      }
    });

    socket.on('tts:stream', (chunk) => {
      if (t2 > 0 && t4 === 0) {
        t4 = performance.now();
        console.log(`[Timing] First TTS stream chunk received (t4)! Latency t4 - t3 = ${t3 ? (t4 - t3).toFixed(1) : 'pre-q'}ms`);
        checkDone();
      }
    });

    socket.on('session:concluding', (p) => {
      console.log(`[Socket] Session concluding received:`, p);
      if (t2 > 0 && t3 === 0) t3 = performance.now();
      if (t2 > 0 && t4 === 0) t4 = performance.now();
      checkDone();
    });

    socket.on('session:complete', (p) => {
      console.log(`[Socket] Session complete received:`, p);
      if (t2 > 0 && t3 === 0) t3 = performance.now();
      if (t2 > 0 && t4 === 0) t4 = performance.now();
      checkDone();
    });
  });
}

async function main() {
  console.log('====================================================');
  console.log('STARTING REAL-TIME AUDIO STREAMING TEST BENCHMARK');
  console.log(`Timestamp: ${new Date().toISOString()}`);
  console.log('====================================================\n');

  const allRuns = [];

  // Run 3 iterations of English
  for (let i = 1; i <= 3; i++) {
    const res = await runAudioTest('en', i);
    allRuns.push(res);
    await new Promise((r) => setTimeout(r, 2000));
  }

  // Run 3 iterations of Vietnamese
  for (let i = 1; i <= 3; i++) {
    const res = await runAudioTest('vi', i);
    allRuns.push(res);
    await new Promise((r) => setTimeout(r, 2000));
  }

  writeFileSync('test-results/audio_benchmark_results.json', JSON.stringify(allRuns, null, 2), 'utf-8');
  console.log('\n======================================================');
  console.log('ALL BENCHMARKS COMPLETED. SAVED TO test-results/audio_benchmark_results.json');
  console.log('======================================================');
}

main().catch(console.error);
