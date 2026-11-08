/**
 * EC-01: Intermittent Speech with Hesitation Pauses
 */
import { readFileSync } from 'fs';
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
        if (key.trim() === 'access_token') this.accessToken = val.trim();
      }
    }
  }

  getCookieHeader() {
    return Array.from(this.cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async request(method, path, body = null) {
    const url = path.startsWith('http') ? path : `${BASE_URL}${path}`;
    const reqHeaders = {};
    if (this.cookies.size > 0) reqHeaders['cookie'] = this.getCookieHeader();
    if (this.accessToken) reqHeaders['authorization'] = `Bearer ${this.accessToken}`;

    let payload = null;
    if (body) {
      reqHeaders['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }

    const res = await fetch(url, { method, headers: reqHeaders, body: payload });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.setCookieFromHeader(setCookie);

    let data;
    try { data = await res.json(); } catch { data = null; }
    return { status: res.status, ok: res.ok, data };
  }

  async post(path, body) { return this.request('POST', path, body); }
  async get(path) { return this.request('GET', path); }
  async put(path, body) { return this.request('PUT', path, body); }
}

async function run() {
  console.log('======================================================');
  console.log('TEST EC-01: Intermittent Speech with Hesitation Pauses');
  console.log('Candidate speaks Part 1 -> 2.5s Pause -> Speaks Part 2');
  console.log('======================================================');

  const ts = Date.now();
  const hr = new ApiClient('HR');
  const can = new ApiClient('Candidate');

  await hr.post('/auth/login', { email: 'hr@example.com', password: 'Hr@123456' });

  const canEmail = `ec01_${ts}@bench.dev`;
  await can.post('/auth/register', {
    email: canEmail,
    password: 'Password123!',
    account_type: 'candidate',
    full_name: 'Hesitation Candidate',
  });

  const orgId = (await hr.get('/organizations')).data[0].id;
  const camp = (await hr.post('/campaigns/with-jd', {
    organization_id: orgId,
    title: `Hesitation Test ${ts}`,
    language_preference: 'vi',
    jd_text: 'Backend engineer role with NodeJS, Docker, PostgreSQL.',
  })).data;

  await hr.put(`/campaigns/${camp.id}/questions`, {
    questions: [
      {
        question_text: 'Hãy giới thiệu kinh nghiệm backend của bạn.',
        expected_answer: 'NodeJS, Docker, PostgreSQL.',
        language: 'vi',
        source: 'hr',
        sort_order: 0,
      },
    ],
  });

  await hr.post(`/campaigns/${camp.id}/publish`);

  const candRes = (await hr.post(`/campaigns/${camp.id}/candidates`, {
    email: canEmail,
    full_name: 'Hesitation Candidate',
  })).data;
  const candidateId = candRes.candidate_id || candRes.id;

  const inviteToken = (await hr.post('/invites', { campaign_id: camp.id, candidate_id: candidateId })).data.token;
  const claimData = (await can.post(`/invites/${inviteToken}/claim`)).data;
  const sessionId = claimData.session_id;

  await can.post('/consents', {
    session_id: sessionId,
    mic: true,
    camera: true,
    screen: true,
    llm_processing: true,
    retention_days: 30,
  });

  await can.post(`/interviews/sessions/${sessionId}/start`);
  console.log(`Session ready: ${sessionId}`);

  const part1 = readFileSync('fixtures/audio/hesitation_part1_16k.pcm');
  const part2 = readFileSync('fixtures/audio/hesitation_part2_16k.pcm');

  return new Promise((resolve, reject) => {
    const socket = io(`${BASE_URL}/interview`, {
      auth: { token: can.accessToken },
      extraHeaders: { cookie: can.getCookieHeader() },
      transports: ['websocket'],
    });

    let currentTurnId = null;
    let currentQuestionId = null;
    let greetingAcknowledged = false;
    let finalTranscripts = [];

    const timeout = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Test timed out after 40s'));
    }, 40000);

    socket.on('connect', () => {
      console.log('[Socket] Connected');
      socket.emit('session:join', { sessionId }, () => {
        socket.emit('session:joined', { sessionId });
      });
    });

    socket.on('session:question', async (q) => {
      console.log(`[Socket] Question: "${q.questionText}" (turnId: ${q.turnId})`);

      if (!greetingAcknowledged && q.turnId?.endsWith(':T1')) {
        greetingAcknowledged = true;
        console.log('[EC-01] Acknowledging greeting, sending ready...');
        socket.emit('session:question_ack', { turnId: q.turnId });
        socket.emit('session:ready', { sessionId });
        return;
      }

      if (!currentTurnId) {
        currentTurnId = q.turnId;
        currentQuestionId = q.questionId;
        socket.emit('session:question_ack', { turnId: q.turnId });

        await new Promise((r) => setTimeout(r, 600));

        // Part 1
        console.log('[Audio] Streaming Part 1 (backend, NodeJS, Docker)...');
        const chunkSize = 8000;
        let offset = 0;
        while (offset < part1.length) {
          socket.emit('audio:chunk', part1.subarray(offset, Math.min(offset + chunkSize, part1.length)));
          offset += chunkSize;
          await new Promise((r) => setTimeout(r, 250));
        }

        // Hesitation: 2.5s pause
        console.log('[Audio] >> Candidate pauses for 2.5s (hesitation / thinking)...');
        const silence = Buffer.alloc(8000, 0);
        for (let i = 0; i < 10; i++) {
          socket.emit('audio:chunk', silence);
          await new Promise((r) => setTimeout(r, 250));
        }

        // Part 2
        console.log('[Audio] Streaming Part 2 (PostgreSQL cao tải)...');
        offset = 0;
        while (offset < part2.length) {
          socket.emit('audio:chunk', part2.subarray(offset, Math.min(offset + chunkSize, part2.length)));
          offset += chunkSize;
          await new Promise((r) => setTimeout(r, 250));
        }

        // Trailing silence 2.0s
        console.log('[Audio] Streaming trailing silence 2.0s...');
        for (let i = 0; i < 8; i++) {
          socket.emit('audio:chunk', silence);
          await new Promise((r) => setTimeout(r, 250));
        }

        // Like the frontend's dual-timer accumulator: one submission with every
        // segment heard (a pause must not end the answer).
        await new Promise((r) => setTimeout(r, 1500));
        try {
          await can.post('/interviews/answers', {
            session_id: sessionId,
            question_index: 0,
            question_id: currentQuestionId || 'q-1',
            turn_id: currentTurnId || 't-1',
            submission_id: `sub_${Date.now()}`,
            question_text: 'Kinh nghiệm backend',
            answer_text: finalTranscripts.join(' '),
            answer_duration_ms: 12000,
          });
          console.log('[Answer] Submitted combined answer');
        } catch (err) {
          console.error('Answer submit err:', err);
        }
      } else {
        console.log(`[Socket] Next turn arrived: "${q.questionText}"`);
        clearTimeout(timeout);
        socket.disconnect();

        const combined = finalTranscripts.join(' ').toLowerCase();
        console.log(`[EC-01] Combined recognized text: "${combined}"`);

        const hasPart1 = combined.includes('backend') || combined.includes('maccan') || combined.includes('docker') || combined.includes('kinh nghiệm');
        const hasPart2 = combined.includes('postgresql') || combined.includes('cơ sở dữ liệu') || combined.includes('tải') || combined.includes('thiết kế');

        console.log(`[EC-01] Has Part 1: ${hasPart1}, Has Part 2: ${hasPart2}`);
        resolve({
          status: hasPart1 && hasPart2 ? 'PASS' : 'FAIL',
          combined,
          hasPart1,
          hasPart2,
        });
      }
    });

    socket.on('transcript:final', async (p) => {
      const text = typeof p === 'string' ? p : p?.text || '';
      console.log(`[Socket] transcript:final: "${text}"`);
      finalTranscripts.push(text);
    });

    socket.on('session:concluding', () => {
      clearTimeout(timeout);
      socket.disconnect();
      const combined = finalTranscripts.join(' ').toLowerCase();
      const hasPart1 = combined.includes('backend') || combined.includes('maccan') || combined.includes('docker') || combined.includes('kinh nghiệm');
      const hasPart2 = combined.includes('postgresql') || combined.includes('cơ sở dữ liệu') || combined.includes('tải') || combined.includes('thiết kế');
      resolve({ status: hasPart1 && hasPart2 ? 'PASS' : 'FAIL', combined, hasPart1, hasPart2 });
    });
  });
}

run().then((res) => {
  console.log('\nFINAL RESULT EC-01:', JSON.stringify(res, null, 2));
  process.exit(res.status === 'PASS' ? 0 : 1);
}).catch((err) => {
  console.error('Error:', err);
  process.exit(1);
});
