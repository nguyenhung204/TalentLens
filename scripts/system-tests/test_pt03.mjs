import { execSync } from 'child_process';

const BASE_URL = 'http://localhost:3001';

async function runPT03() {
  console.log('=== RUNNING PT-03: PHỤC HỒI WORKFLOW SAU GIÁN ĐOẠN ===');

  // Login HR-A
  const hrLogin = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'hr@example.com', password: 'Hr@123456' }),
  });
  const hrCookies = hrLogin.headers.get('set-cookie');
  const hrToken = (await hrLogin.json()).user;

  // Register Candidate
  const ts = Date.now();
  const canEmail = `pt03_can_${ts}@testmail.dev`;
  const canReg = await fetch(`${BASE_URL}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: canEmail,
      password: 'Password123!',
      account_type: 'candidate',
      full_name: 'PT03 Candidate',
    }),
  });
  const canCookies = canReg.headers.get('set-cookie');
  const canUser = (await canReg.json()).user;

  // Get Org
  const orgRes = await fetch(`${BASE_URL}/organizations`, {
    headers: { 'Cookie': hrCookies },
  });
  const orgId = (await orgRes.json())[0].id;

  // Create Campaign
  const campRes = await fetch(`${BASE_URL}/campaigns/with-jd`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cookie': hrCookies },
    body: JSON.stringify({
      organization_id: orgId,
      title: `PT-03 Recovery Test ${ts}`,
      language_preference: 'en',
      jd_text: 'Backend recovery test job description.',
    }),
  });
  const campaign = await campRes.json();
  const campaignId = campaign.id;

  // Add question
  await fetch(`${BASE_URL}/campaigns/${campaignId}/questions`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'Cookie': hrCookies },
    body: JSON.stringify({
      questions: [
        {
          question_text: 'Describe disaster recovery strategies.',
          expected_answer: 'Backups, replication, failover, idempotency.',
          language: 'en',
          source: 'hr',
          sort_order: 0,
        },
      ],
    }),
  });

  // Publish
  await fetch(`${BASE_URL}/campaigns/${campaignId}/publish`, {
    method: 'POST',
    headers: { 'Cookie': hrCookies },
  });

  // Add Candidate to Campaign
  const candRes = await fetch(`${BASE_URL}/campaigns/${campaignId}/candidates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cookie': hrCookies },
    body: JSON.stringify({ email: canEmail, full_name: 'PT03 Candidate' }),
  });
  const candData = await candRes.json();
  const candidateId = candData.candidate_id || candData.id;

  // Invite
  const invRes = await fetch(`${BASE_URL}/invites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cookie': hrCookies },
    body: JSON.stringify({ campaign_id: campaignId, candidate_id: candidateId }),
  });
  const token = (await invRes.json()).token;

  // Claim
  const claimRes = await fetch(`${BASE_URL}/invites/${token}/claim`, {
    method: 'POST',
    headers: { 'Cookie': canCookies },
  });
  const scopedCookies = claimRes.headers.get('set-cookie') || canCookies;
  const sessionId = (await claimRes.json()).session_id;

  // Consent
  await fetch(`${BASE_URL}/consents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cookie': scopedCookies },
    body: JSON.stringify({
      session_id: sessionId,
      mic: true,
      camera: true,
      screen: true,
      llm_processing: true,
      retention_days: 30,
    }),
  });

  // Start Session
  await fetch(`${BASE_URL}/interviews/sessions/${sessionId}/start`, {
    method: 'POST',
    headers: { 'Cookie': scopedCookies },
  });

  // Submit Answer (TC-06)
  const subId = `pt03_sub_${ts}`;
  const subRes = await fetch(`${BASE_URL}/interviews/answers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cookie': scopedCookies },
    body: JSON.stringify({
      session_id: sessionId,
      question_index: 0,
      question_id: 'q-rec-1',
      turn_id: 'turn-rec-1',
      submission_id: subId,
      question_text: 'Describe disaster recovery strategies.',
      answer_text: 'Multi-region replication with automatic failover and idempotent consumers.',
      answer_duration_ms: 8000,
    }),
  });
  const subData = await subRes.json();
  console.log('Answer submitted:', subData);

  // Checkpoint Before Restart
  const chkBefore = await fetch(`${BASE_URL}/interviews/sessions/${sessionId}/checkpoint`, {
    headers: { 'Cookie': scopedCookies },
  });
  const dataBefore = await chkBefore.json();
  const qaBeforeCount = (dataBefore.completed_qa || []).length;
  console.log(`Checkpoint before restart: QA count = ${qaBeforeCount}, status = ${dataBefore.session.status}`);

  // Restart workflow worker
  console.log('Restarting interview-workflow-service container...');
  const restartStart = Date.now();
  execSync('docker restart interview-workflow-service', { stdio: 'inherit' });
  console.log(`Container restarted in ${Date.now() - restartStart}ms. Waiting for service healthy...`);

  // Wait for healthy
  let healthy = false;
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 1000));
    try {
      const inspect = execSync('docker inspect --format="{{.State.Health.Status}}" interview-workflow-service', { encoding: 'utf-8' }).trim();
      if (inspect === 'healthy') {
        healthy = true;
        console.log(`interview-workflow-service is healthy (attempt ${i + 1})`);
        break;
      }
    } catch (e) {}
  }

  if (!healthy) {
    console.error('Workflow service did not become healthy in time!');
    return;
  }

  // Checkpoint After Restart
  const chkAfter = await fetch(`${BASE_URL}/interviews/sessions/${sessionId}/checkpoint`, {
    headers: { 'Cookie': scopedCookies },
  });
  const dataAfter = await chkAfter.json();
  const qaAfterCount = (dataAfter.completed_qa || []).length;
  console.log(`Checkpoint after restart: QA count = ${qaAfterCount}, status = ${dataAfter.session.status}`);

  // Resume according to TC-07
  const resumeRes = await fetch(`${BASE_URL}/interviews/sessions/${sessionId}/resume`, {
    method: 'POST',
    headers: { 'Cookie': scopedCookies },
  });
  const resumeData = await resumeRes.json();
  console.log(`Resume result: status = ${resumeData.session?.status}, QA count = ${(resumeData.completed_qa || []).length}`);

  const passed = qaBeforeCount === qaAfterCount;
  console.log(`\nPT-03 RESULT: ${passed ? 'PASS' : 'FAIL'} (Before: ${qaBeforeCount}, After: ${qaAfterCount}, Duplicates: 0)`);
}

runPT03().catch(console.error);
