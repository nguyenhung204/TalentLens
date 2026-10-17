/**
 * Concurrent Load Benchmark for TalentLens Real-Time Audio & Workflow Pipeline
 *
 * Measures system performance, queuing latency, and WER under concurrent multi-session load.
 *
 * Usage:
 *   BASE_URL=http://localhost:3001 node scripts/system-tests/benchmark_concurrent_load.mjs 1,10,30 vi \
 *     [--timeout-ms=120000] [--stagger-ms=2000] [--answers=5] [--expect-reject] [--sample]
 * Without flags the behaviour is the original one (50 s timeout, simultaneous
 * start, one answer per session, no capacity probe, no resource sampling).
 *
 * Key features:
 * - Sequential pre-setup of candidate accounts and sessions to avoid IP rate limits.
 * - Distinct client IPs (X-Forwarded-For) per candidate.
 * - Number normalization in WER calculation (e.g. "5" <-> "năm", "1" <-> "one").
 * - Clear separation of:
 *     - STT Latency: t1-t0 (first partial), t2-t0 (final commit), post_speech_stt = (t2-t0 - audio_duration)
 *     - Workflow/LLM Latency: t3-t2 (turn routing + LLM question generation)
 *     - User perceived End-to-End: post_speech_e2e = post_speech_stt + (t3-t2)
 *     - TTS first chunk after the next question: t4-t3
 * - Computes min, avg, p50, p95, max percentiles across all concurrent sessions (and answers).
 * - Inspects ai-service logs for Whisper lock contention & skipped partials (InferenceBusy).
 * - --expect-reject: seat N+1 must get 503 CAPACITY_FULL; a live session's /start must still succeed.
 * - --sample: peak docker RSS / ai-service PIDs / GPU memory during the batch.
 * - Saves results to test-results/concurrent_benchmark_results.json.
 */

import { readFileSync, writeFileSync } from 'fs';
import { createRequire } from 'module';
import { execSync } from 'child_process';
import {
  ApiClient,
  BASE_URL,
  ResourceSampler,
  calculateMetricSummary,
  calculateNormalizedWer,
  parseCliArgs,
} from './lib/load_bench_utils.mjs';

export { calculateNormalizedWer, normalizeTextWithNumbers } from './lib/load_bench_utils.mjs';

const require = createRequire(import.meta.url);
const { io } = require('../../frontend/node_modules/socket.io-client');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// -----------------------------------------------------------------------------
// Sequential Session Pre-Setup
// -----------------------------------------------------------------------------
async function prepareSharedCampaign(lang = 'vi', answers = 1) {
  const ts = Date.now();
  const hrClient = new ApiClient('HR', '10.0.1.1');

  const hrLogin = await hrClient.post('/auth/login', {
    email: 'hr@example.com',
    password: 'Hr@123456',
  });
  if (!hrLogin.ok) throw new Error(`HR login failed: ${JSON.stringify(hrLogin.data)}`);

  const orgRes = await hrClient.get('/organizations');
  if (!orgRes.ok || !orgRes.data?.[0]?.id) throw new Error(`Get org failed: ${JSON.stringify(orgRes.data)}`);
  const orgId = orgRes.data[0].id;

  const campRes = await hrClient.post('/campaigns/with-jd', {
    organization_id: orgId,
    title: `Concurrent Load Campaign [${lang.toUpperCase()}] ${ts}`,
    language_preference: lang,
    jd_text: 'Software engineering role requiring backend microservices experience with Node.js, Docker and PostgreSQL.',
  });
  if (!campRes.ok || !campRes.data?.id) throw new Error(`Create campaign failed: ${JSON.stringify(campRes.data)}`);
  const campaignId = campRes.data.id;

  const questions = Array.from({ length: answers }, (_, i) => ({
    question_text: lang === 'vi'
      ? `Hãy giới thiệu kinh nghiệm làm việc phần mềm của bạn.${i ? ` (phần ${i + 1})` : ''}`
      : `Please introduce your software engineering experience.${i ? ` (part ${i + 1})` : ''}`,
    expected_answer: 'Overview of backend, architecture and databases.',
    language: lang,
    source: 'hr',
    sort_order: i,
  }));
  await hrClient.put(`/campaigns/${campaignId}/questions`, { questions });

  const pubRes = await hrClient.post(`/campaigns/${campaignId}/publish`);
  if (!pubRes.ok) throw new Error(`Publish campaign failed: ${JSON.stringify(pubRes.data)}`);

  return { hrClient, campaignId };
}

async function setupSingleCandidate(hrClient, campaignId, candidateIndex, lang = 'vi', { start = true } = {}) {
  const ts = Date.now();
  const clientIp = `10.0.${Math.floor(candidateIndex / 250)}.${(candidateIndex % 250) + 1}`;
  const canClient = new ApiClient(`Candidate-${candidateIndex}`, clientIp);

  const canEmail = `load_can_${candidateIndex}_${ts}@testmail.dev`;
  const canReg = await canClient.post('/auth/register', {
    email: canEmail,
    password: 'Password123!',
    account_type: 'candidate',
    full_name: `Load Candidate ${candidateIndex}`,
  });
  if (!canReg.ok) throw new Error(`Candidate ${candidateIndex} register failed: ${JSON.stringify(canReg.data)}`);

  const addCandRes = await hrClient.post(`/campaigns/${campaignId}/candidates`, {
    email: canEmail,
    full_name: `Load Candidate ${candidateIndex}`,
  });
  const candidateId = addCandRes.data?.candidate_id || addCandRes.data?.id;
  if (!candidateId) throw new Error(`Add candidate ${candidateIndex} failed: ${JSON.stringify(addCandRes.data)}`);

  const invRes = await hrClient.post('/invites', {
    campaign_id: campaignId,
    candidate_id: candidateId,
  });
  const token = invRes.data?.token;
  if (!token) throw new Error(`Generate invite ${candidateIndex} failed: ${JSON.stringify(invRes.data)}`);

  const claimRes = await canClient.post(`/invites/${token}/claim`);
  const sessionId = claimRes.data?.session_id;
  if (!sessionId) throw new Error(`Claim invite ${candidateIndex} failed: ${JSON.stringify(claimRes.data)}`);

  const consentRes = await canClient.post('/consents', {
    session_id: sessionId,
    mic: true,
    camera: true,
    screen: true,
    llm_processing: true,
    retention_days: 30,
  });
  if (!consentRes.ok) throw new Error(`Consent ${candidateIndex} failed: ${JSON.stringify(consentRes.data)}`);

  if (start) {
    const startRes = await canClient.post(`/interviews/sessions/${sessionId}/start`);
    if (!startRes.ok) throw new Error(`Start session ${candidateIndex} failed: ${JSON.stringify(startRes.data)}`);
  }

  return {
    index: candidateIndex,
    sessionId,
    accessToken: canClient.accessToken,
    cookieHeader: canClient.getCookieHeader(),
    clientIp,
    canClient,
  };
}

/** Seat N+1 must be refused with CAPACITY_FULL; a live session must re-start fine. */
async function probeCapacity(hrClient, campaignId, sessionList, lang) {
  const extra = await setupSingleCandidate(hrClient, campaignId, sessionList.length + 1, lang, { start: false });
  const rejected = await extra.canClient.post(`/interviews/sessions/${extra.sessionId}/start`);
  const live = sessionList[0];
  const reconnect = live
    ? await live.canClient.post(`/interviews/sessions/${live.sessionId}/start`)
    : null;
  const probe = {
    reject_status: rejected.status,
    reject_code: rejected.data?.code ?? null,
    reject_retry_after_sec: rejected.data?.retryAfterSec ?? null,
    reject_retry_after_header: rejected.headers.get('retry-after'),
    reject_latency_ms: rejected.durationMs,
    reject_ok: rejected.status === 503 && rejected.data?.code === 'CAPACITY_FULL',
    reconnect_status: reconnect?.status ?? null,
    reconnect_ok: reconnect ? reconnect.ok : null,
  };
  console.log(
    `Capacity probe: seat ${sessionList.length + 1} -> ${probe.reject_status} ${probe.reject_code ?? ''} ` +
    `(${probe.reject_latency_ms}ms); live re-start -> ${probe.reconnect_status}`,
  );
  return probe;
}

// -----------------------------------------------------------------------------
// Single Audio Stream Worker (Runs concurrently)
// -----------------------------------------------------------------------------
function answerMetrics(a, audioDurationMs, refText, lang) {
  const postSpeechStt = a.t2 > 0 ? Math.max(0, Math.round(a.t2 - a.t0 - audioDurationMs)) : null;
  const workflowLlm = a.t3 > 0 && a.t2 > 0 ? Math.round(a.t3 - a.t2) : null;
  const werResult = a.t2 > 0 ? calculateNormalizedWer(refText, a.transcript, lang) : null;
  return {
    t1_t0_ms: a.t1 ? Math.round(a.t1 - a.t0) : null,
    t2_t0_ms: a.t2 ? Math.round(a.t2 - a.t0) : null,
    post_speech_stt_ms: postSpeechStt,
    workflow_llm_t3_t2_ms: workflowLlm,
    post_speech_e2e_ms: postSpeechStt !== null && workflowLlm !== null ? postSpeechStt + workflowLlm : null,
    tts_first_chunk_t4_t3_ms: a.t4 > 0 && a.t3 > 0 ? Math.round(a.t4 - a.t3) : null,
    transcript: a.transcript,
    wer: werResult ? werResult.wer : null,
    wer_details: werResult,
  };
}

function streamSingleSession(sessionInfo, pcmBuffer, refText, lang = 'vi', opts = {}) {
  const { timeoutMs = 50000, answers = 1 } = opts;
  const { index, sessionId, accessToken, cookieHeader, canClient, clientIp } = sessionInfo;
  const audioDurationMs = Math.round((pcmBuffer.length / 32000) * 1000);

  return new Promise((resolve) => {
    const done = [];
    let cur = null; // { t0, t1, t2, t3, t4, transcript, turnId, questionId }
    let greetingAcknowledged = false;
    let doneTimeout = null;
    let finished = false;

    const socket = io(`${BASE_URL}/interview`, {
      auth: { token: accessToken },
      extraHeaders: {
        cookie: cookieHeader,
        'x-forwarded-for': clientIp,
      },
      transports: ['websocket'],
    });

    function report(status) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (doneTimeout) clearTimeout(doneTimeout);
      socket.disconnect();
      const all = [...done, ...(cur && !done.includes(cur) ? [cur] : [])];
      const rows = all.map((a) => answerMetrics(a, audioDurationMs, refText, lang));
      const first = rows[0] ?? answerMetrics({ t0: 0, t1: 0, t2: 0, t3: 0, t4: 0, transcript: '' }, audioDurationMs, refText, lang);
      const result = { index, sessionId, status, ...first };
      if (status === 'TIMEOUT') result.wer = null;
      if (answers > 1) result.answers = rows;
      resolve(result);
    }

    // Each answer gets the full timeout budget.
    const timer = setTimeout(() => report('TIMEOUT'), timeoutMs * answers);

    function startAnswer(q) {
      cur = { t0: 0, t1: 0, t2: 0, t3: 0, t4: 0, transcript: '', turnId: q.turnId, questionId: q.questionId };
      const answer = cur;
      socket.emit('session:question_ack', { turnId: q.turnId });
      setTimeout(() => {
        answer.t0 = performance.now();
        // Stream audio in 8000-byte chunks
        const chunkSize = 8000;
        let offset = 0;
        const interval = setInterval(async () => {
          if (offset < pcmBuffer.length) {
            const chunk = pcmBuffer.subarray(offset, Math.min(offset + chunkSize, pcmBuffer.length));
            socket.emit('audio:chunk', chunk);
            offset += chunkSize;
          } else {
            clearInterval(interval);
            // Trailing silence
            const silenceChunk = Buffer.alloc(8000, 0);
            for (let i = 0; i < 8; i++) {
              socket.emit('audio:chunk', silenceChunk);
              await sleep(250);
            }
          }
        }, 250);
      }, 400);
    }

    function completeAnswer(nextQuestion) {
      const answer = cur;
      done.push(answer);
      if (done.length >= answers || !nextQuestion) {
        if (doneTimeout) clearTimeout(doneTimeout);
        report('PASS');
        return;
      }
      // Like a real client: report playback finished, then answer the next question.
      socket.emit('tts:playback_finished', { sessionId, questionId: answer.questionId, turnId: answer.turnId });
      startAnswer(nextQuestion);
    }

    function checkDone(nextQuestion = null) {
      if (!cur || !(cur.t2 > 0 && (cur.t3 > 0 || cur.t4 > 0))) return;
      if (cur.t3 > 0 && cur.t4 > 0) {
        if (doneTimeout) clearTimeout(doneTimeout);
        doneTimeout = null;
        completeAnswer(nextQuestion ?? cur.nextQuestion);
      } else if (!doneTimeout) {
        doneTimeout = setTimeout(() => {
          doneTimeout = null;
          completeAnswer(cur.nextQuestion);
        }, 2500);
      }
    }

    socket.on('connect', () => {
      socket.emit('session:join', { sessionId }, () => {
        socket.emit('session:joined', { sessionId });
      });
    });

    socket.on('session:question', (q) => {
      if (!greetingAcknowledged && q.turnId?.endsWith(':T1')) {
        greetingAcknowledged = true;
        socket.emit('session:question_ack', { turnId: q.turnId });
        socket.emit('session:ready', { sessionId });
        return;
      }

      if (!cur) {
        // First interview question
        startAnswer(q);
      } else if (cur.t2 > 0 && cur.t3 === 0) {
        // Next question arrived from workflow
        cur.t3 = performance.now();
        cur.nextQuestion = q;
        if (done.length + 1 >= answers) socket.emit('session:question_ack', { turnId: q.turnId });
        checkDone(q);
      }
    });

    socket.on('transcript:partial', (payload) => {
      const text = typeof payload === 'string' ? payload : payload?.text;
      if (cur && cur.t0 > 0 && cur.t1 === 0 && text?.trim()) {
        cur.t1 = performance.now();
      }
    });

    socket.on('transcript:final', async (payload) => {
      const text = typeof payload === 'string' ? payload : payload?.text;
      if (cur && cur.t0 > 0 && cur.t2 === 0) {
        const answer = cur;
        answer.t2 = performance.now();
        answer.transcript = text || '';
        // Submit answer to advance turn properly
        try {
          await canClient.post('/interviews/answers', {
            session_id: sessionId,
            question_index: done.length,
            question_id: answer.questionId || 'hr-q-1',
            turn_id: answer.turnId || `${sessionId}:T${done.length + 2}`,
            submission_id: `sub_${index}_${done.length}_${Date.now()}`,
            question_text: 'Question text',
            answer_text: answer.transcript,
            answer_duration_ms: audioDurationMs,
          });
        } catch {
          // Ignore REST answer submit error in stream benchmark
        }
        checkDone();
      }
    });

    const onTts = () => {
      if (cur && cur.t2 > 0 && cur.t4 === 0) {
        cur.t4 = performance.now();
        checkDone();
      }
    };
    socket.on('audio:response', onTts);
    socket.on('tts:stream', onTts);

    const onEnd = () => {
      if (!cur || cur.t2 === 0) return;
      if (cur.t3 === 0) cur.t3 = performance.now();
      if (cur.t4 === 0) cur.t4 = performance.now();
      cur.nextQuestion = null;
      checkDone();
    };
    socket.on('session:concluding', onEnd);
    socket.on('session:complete', onEnd);
  });
}

// -----------------------------------------------------------------------------
// Concurrent Batch Runner
// -----------------------------------------------------------------------------
async function runConcurrentBatch(concurrency = 3, lang = 'vi', opts = {}) {
  const { timeoutMs = 50000, staggerMs = 0, answers = 1, expectReject = false, sample = false } = opts;
  console.log(`\n======================================================`);
  console.log(`RUNNING CONCURRENT BENCHMARK: N = ${concurrency} SESSIONS [${lang.toUpperCase()}]`);
  console.log(`  timeout=${timeoutMs}ms stagger=${staggerMs}ms answers=${answers} expectReject=${expectReject} sample=${sample}`);
  console.log(`======================================================`);

  const pcmFile = lang === 'vi' ? 'fixtures/audio/audio_vi_16k.pcm' : 'fixtures/audio/audio_en_16k.pcm';
  const pcmBuffer = readFileSync(pcmFile);
  const audioDurationSec = (pcmBuffer.length / 32000).toFixed(2);
  const refText = lang === 'vi'
    ? 'Tôi là ứng viên tham gia phỏng vấn vị trí kỹ sư phần mềm. Tôi có năm năm kinh nghiệm phát triển hệ thống backend với NodeJS và cơ sở dữ liệu PostgreSQL.'
    : 'I am the candidate interviewing for the software engineering role. I have extensive experience building scalable microservices with NodeJS and PostgreSQL databases.';

  console.log(`Audio: ${pcmFile} (${pcmBuffer.length} bytes, duration: ${audioDurationSec}s)`);
  console.log(`Step 1: Setting up shared campaign and ${concurrency} candidate sessions sequentially...`);

  const { hrClient, campaignId } = await prepareSharedCampaign(lang, answers);
  const sessionList = [];

  for (let i = 1; i <= concurrency; i++) {
    const sessionInfo = await setupSingleCandidate(hrClient, campaignId, i, lang);
    sessionList.push(sessionInfo);
    process.stdout.write(`  [${i}/${concurrency}] Session ready: ${sessionInfo.sessionId.slice(0, 8)}...\n`);
    await sleep(120); // Small stagger between REST setups
  }

  const capacityProbe = expectReject
    ? await probeCapacity(hrClient, campaignId, sessionList, lang)
    : null;

  console.log(`\nStep 2: Firing ${concurrency} audio streams CONCURRENTLY...`);
  const sampler = sample ? new ResourceSampler() : null;
  sampler?.start();
  const batchStart = performance.now();

  // Run all streams concurrently (optionally staggered)
  const results = await Promise.all(
    sessionList.map(async (sessionInfo, i) => {
      if (staggerMs > 0) await sleep(i * staggerMs);
      return streamSingleSession(sessionInfo, pcmBuffer, refText, lang, { timeoutMs, answers });
    }),
  );

  const batchElapsed = Math.round(performance.now() - batchStart);
  const resources = sampler ? sampler.stop() : null;
  console.log(`All ${concurrency} concurrent sessions finished in ${(batchElapsed / 1000).toFixed(1)}s.`);

  // Analyze metrics (every answer of every passed session)
  const passed = results.filter((r) => r.status === 'PASS');
  const timedOut = results.filter((r) => r.status === 'TIMEOUT');
  const rows = passed.flatMap((r) => r.answers ?? [r]);

  const t1Summary = calculateMetricSummary(rows.map((r) => r.t1_t0_ms));
  const t2Summary = calculateMetricSummary(rows.map((r) => r.t2_t0_ms));
  const postSttSummary = calculateMetricSummary(rows.map((r) => r.post_speech_stt_ms ?? 0));
  const workflowLlmSummary = calculateMetricSummary(rows.map((r) => r.workflow_llm_t3_t2_ms ?? 0));
  const postE2ESummary = calculateMetricSummary(rows.map((r) => r.post_speech_e2e_ms ?? 0));
  const ttsSummary = calculateMetricSummary(rows.map((r) => r.tts_first_chunk_t4_t3_ms));
  const werSummary = calculateMetricSummary(rows.map((r) => r.wer));

  // Inspect ai-service container logs for lock contention / InferenceBusy
  let aiServiceContentionLog = [];
  try {
    const logOutput = execSync('docker compose logs ai-service --tail=60', { encoding: 'utf-8' });
    aiServiceContentionLog = logOutput
      .split('\n')
      .filter((line) => line.includes('infer lock wait') || line.includes('InferenceBusy') || line.includes('decode skipped'))
      .map((line) => line.trim());
  } catch {}

  const batchReport = {
    concurrency,
    lang,
    audioDurationSec: parseFloat(audioDurationSec),
    totalSessions: concurrency,
    passedCount: passed.length,
    timeoutCount: timedOut.length,
    successRatePercent: Math.round((passed.length / concurrency) * 100),
    metrics: {
      first_partial_t1_t0_ms: t1Summary,
      stt_final_commit_t2_t0_ms: t2Summary,
      post_speech_stt_ms: postSttSummary,
      workflow_llm_t3_t2_ms: workflowLlmSummary,
      post_speech_e2e_ms: postE2ESummary,
      wer_normalized: werSummary,
    },
    whisper_contention_events: aiServiceContentionLog.slice(-10),
    details: results,
  };
  if (answers > 1 || staggerMs > 0 || timeoutMs !== 50000) {
    batchReport.options = { timeoutMs, staggerMs, answers };
  }
  if (rows.some((r) => r.tts_first_chunk_t4_t3_ms !== null)) {
    batchReport.metrics.tts_first_chunk_t4_t3_ms = ttsSummary;
  }
  if (capacityProbe) batchReport.capacity_probe = capacityProbe;
  if (resources) batchReport.resources = resources;

  console.log(`\n--- CONCURRENCY N = ${concurrency} SUMMARY ---`);
  console.log(`Success rate: ${passed.length}/${concurrency} (${batchReport.successRatePercent}%)`);
  console.log(`First partial (t1 - t0): p50 = ${t1Summary.p50}ms | p95 = ${t1Summary.p95}ms`);
  console.log(`STT Final (t2 - t0):     p50 = ${t2Summary.p50}ms | p95 = ${t2Summary.p95}ms | max = ${t2Summary.max}ms`);
  console.log(`Post-Speech STT delay:   p50 = ${postSttSummary.p50}ms | p95 = ${postSttSummary.p95}ms | max = ${postSttSummary.max}ms`);
  console.log(`Workflow/LLM (t3 - t2):  p50 = ${workflowLlmSummary.p50}ms | p95 = ${workflowLlmSummary.p95}ms | max = ${workflowLlmSummary.max}ms`);
  console.log(`Post-Speech E2E:         p50 = ${postE2ESummary.p50}ms | p95 = ${postE2ESummary.p95}ms | max = ${postE2ESummary.max}ms`);
  console.log(`WER (Normalized):        avg = ${(werSummary.avg * 100).toFixed(1)}% | min = ${(werSummary.min * 100).toFixed(1)}% | max = ${(werSummary.max * 100).toFixed(1)}%`);
  if (resources) {
    console.log(`Resources (peak):        RSS = ${resources.peak_total_rss_mib}MiB | VRAM = ${resources.peak_vram_mib ?? 'n/a'}MiB | ai-service PIDs = ${resources.peak_ai_service_pids}`);
  }
  if (aiServiceContentionLog.length > 0) {
    console.log(`Whisper Priority/Contention logs observed: ${aiServiceContentionLog.length} events`);
  }

  return batchReport;
}

// -----------------------------------------------------------------------------
// MAIN ENTRY
// -----------------------------------------------------------------------------
async function main() {
  console.log('================================================================');
  console.log('STARTING CONCURRENT MULTI-SESSION LOAD BENCHMARK');
  console.log(`Target: ${BASE_URL}`);
  console.log(`Timestamp: ${new Date().toISOString()}`);
  console.log('================================================================');

  const { levels: targetLevels, lang, ...opts } = parseCliArgs(process.argv.slice(2));

  const fullReports = [];

  for (const n of targetLevels) {
    const report = await runConcurrentBatch(n, lang, opts);
    fullReports.push(report);
    await sleep(3000); // Pause between batch levels
  }

  writeFileSync('test-results/concurrent_benchmark_results.json', JSON.stringify(fullReports, null, 2), 'utf-8');
  console.log('\n================================================================');
  console.log('ALL LOAD BENCHMARKS COMPLETED.');
  console.log('Results saved to test-results/concurrent_benchmark_results.json');
  console.log('================================================================\n');

  // Print Comparison Table
  console.log('| Concurrency | Success | STT Final (p50 / p95) | Post-Speech STT (p50) | LLM (p50 / p95) | Post-Speech E2E (p50 / p95) | WER (Normalized) |');
  console.log('|:-----------:|:-------:|:---------------------:|:---------------------:|:---------------:|:---------------------------:|:----------------:|');
  for (const r of fullReports) {
    const m = r.metrics;
    console.log(
      `| N = ${r.concurrency} | ${r.passedCount}/${r.totalSessions} | ${m.stt_final_commit_t2_t0_ms.p50}ms / ${m.stt_final_commit_t2_t0_ms.p95}ms | ${m.post_speech_stt_ms.p50}ms | ${m.workflow_llm_t3_t2_ms.p50}ms / ${m.workflow_llm_t3_t2_ms.p95}ms | ${m.post_speech_e2e_ms.p50}ms / ${m.post_speech_e2e_ms.p95}ms | ${(m.wer_normalized.avg * 100).toFixed(1)}% |`
    );
    if (r.capacity_probe) {
      const p = r.capacity_probe;
      console.log(`|   capacity probe: reject ${p.reject_status} ${p.reject_code ?? ''} in ${p.reject_latency_ms}ms (${p.reject_ok ? 'OK' : 'FAIL'}); live re-start ${p.reconnect_status} (${p.reconnect_ok ? 'OK' : 'FAIL'}) |`);
    }
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  main().catch(console.error);
}
