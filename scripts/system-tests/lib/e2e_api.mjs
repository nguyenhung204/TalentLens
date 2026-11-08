/**
 * HR-side API setup (campaign, questions, invite) and the post-interview
 * pipeline check, via the gateway. Reuses ApiClient from load_bench_utils.
 */

import { ApiClient } from './load_bench_utils.mjs';
import { GATEWAY, LANG, sleep, truncate } from './e2e_config.mjs';

/** Same client, but paths are resolved against E2E_GATEWAY instead of BASE_URL. */
export class GatewayClient extends ApiClient {
  constructor(name = 'e2e') { super(name); }
  request(method, path, body) { return super.request(method, `${GATEWAY}${path}`, body); }
}

export async function setupInvite(tag) {
  const ts = Date.now();
  const hr = new GatewayClient();
  const login = await hr.post('/auth/login', { email: 'hr@example.com', password: 'Hr@123456' });
  if (!login.ok) throw new Error(`HR login failed ${login.status} ${JSON.stringify(login.data)}`);
  const email = `e2e_${tag}_${ts}@testmail.dev`;
  const password = 'Password123!';
  const reg = await new GatewayClient().post('/auth/register', {
    email, password, account_type: 'candidate', full_name: `E2E ${tag}`,
  });
  if (!reg.ok) throw new Error(`register failed ${JSON.stringify(reg.data)}`);
  const orgs = await hr.get('/organizations');
  const orgId = orgs.data?.[0]?.id;
  if (!orgId) throw new Error(`no org ${JSON.stringify(orgs.data)}`);
  const camp = await hr.post('/campaigns/with-jd', {
    organization_id: orgId,
    title: `E2E Browser ${tag} ${ts}`,
    language_preference: LANG,
    jd_text: 'Backend software engineer building Node.js microservices with PostgreSQL, Kafka and Docker.',
  });
  if (!camp.data?.id) throw new Error(`campaign failed ${JSON.stringify(camp.data)}`);
  const campaignId = camp.data.id;
  const qs = LANG === 'vi'
    ? [
      'Bạn hãy giới thiệu về kinh nghiệm làm kỹ sư phần mềm của mình.',
      'Hãy mô tả một hệ thống backend bạn đã thiết kế và các đánh đổi bạn đã chọn.',
      'Bạn xử lý một truy vấn PostgreSQL chậm trên production như thế nào?',
    ]
    : [
      'Please introduce your background as a software engineer.',
      'Describe a backend system you designed and the trade-offs you made.',
      'How do you debug a slow PostgreSQL query in production?',
    ];
  const q = await hr.put(`/campaigns/${campaignId}/questions`, {
    questions: qs.map((text, i) => ({
      question_text: text, expected_answer: 'Concrete engineering experience.', language: LANG, source: 'hr', sort_order: i,
    })),
  });
  if (!q.ok) throw new Error(`questions failed ${JSON.stringify(q.data)}`);
  const pub = await hr.post(`/campaigns/${campaignId}/publish`);
  if (!pub.ok) throw new Error(`publish failed ${JSON.stringify(pub.data)}`);
  const add = await hr.post(`/campaigns/${campaignId}/candidates`, { email, full_name: `E2E ${tag}` });
  const candidateId = add.data?.candidate_id || add.data?.id;
  if (!candidateId) throw new Error(`add candidate failed ${JSON.stringify(add.data)}`);
  const inv = await hr.post('/invites', { campaign_id: campaignId, candidate_id: candidateId });
  if (!inv.data?.token) throw new Error(`invite failed ${JSON.stringify(inv.data)}`);
  return { hr, email, password, campaignId, candidateId, token: inv.data.token };
}

export async function checkPipeline(hr, sessionId, budgetMs = 180000) {
  const out = { sessionId, polls: 0, history: null, reportListed: false, media: null, audit: null };
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    out.polls++;
    const h = await hr.get(`/history/${sessionId}`);
    out.history = { http: h.status, status: h.data?.status, overall_score: h.data?.overall_score, questions: h.data?.questions?.length, scored: (h.data?.questions || []).filter((q) => q.score != null || q.evaluation).length, hasSummary: !!h.data?.summary };
    if (h.data?.status === 'completed' && h.data?.overall_score != null) break;
    await sleep(10000);
  }
  const list = await hr.get('/reports');
  const items = Array.isArray(list.data) ? list.data : list.data?.items || [];
  const row = items.find((r) => (r.session_id || r.id) === sessionId);
  out.reportListed = !!row; out.reportRow = row ? truncate(row, 400) : null;
  const media = await hr.get(`/media/sessions/${sessionId}`);
  out.media = { http: media.status, body: truncate(media.data, 600) };
  const audit = await hr.get(`/reports/${sessionId}/audit`);
  out.audit = { http: audit.status, entries: audit.data?.entries?.length };
  out.elapsedMs = budgetMs - Math.max(0, deadline - Date.now());
  return out;
}
