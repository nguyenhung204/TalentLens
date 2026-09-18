-- Development-only data to make the campaign, question-bank and Mail flows
-- usable on a clean local database.  Each statement is idempotent.

-- Fix literal \n in body text (from old seed data)
UPDATE system_mail_templates
SET content_snapshot = jsonb_set(
  content_snapshot,
  '{body}',
  to_jsonb(replace(content_snapshot->>'body', E'\\n', E'\n'))
)
WHERE content_snapshot->>'body' LIKE '%\\n%';

-- Ensure all template bodies contain {{interview_url}} so the link is in the email text
UPDATE system_mail_templates
SET content_snapshot = jsonb_set(
  content_snapshot,
  '{body}',
  to_jsonb(content_snapshot->>'body' || E'\n\nStart your interview here:\n{{interview_url}}')
)
WHERE language = 'en'
  AND content_snapshot->>'body' NOT LIKE '%interview_url%';

UPDATE system_mail_templates
SET content_snapshot = jsonb_set(
  content_snapshot,
  '{body}',
  to_jsonb(content_snapshot->>'body' || E'\n\nBắt đầu phỏng vấn tại đây:\n{{interview_url}}')
)
WHERE language = 'vi'
  AND content_snapshot->>'body' NOT LIKE '%interview_url%';

-- Ensure {{organization_name}} is present in EN templates missing it
UPDATE system_mail_templates
SET content_snapshot = jsonb_set(
  content_snapshot,
  '{body}',
  to_jsonb(replace(
    content_snapshot->>'body',
    'We would be delighted to invite you to interview for {{campaign_title}}.',
    'We would be delighted to invite you to interview for the {{campaign_title}} position at {{organization_name}}.'
  ))
)
WHERE language = 'en'
  AND content_snapshot->>'body' NOT LIKE '%organization_name%';

INSERT INTO question_bank_items
  (scope, organization_id, question_text_en, question_text_vi, expected_answer_en, expected_answer_vi, tags, category, difficulty)
SELECT 'system', NULL, seed.question_en, seed.question_vi, seed.answer_en, seed.answer_vi,
       seed.tags, seed.category, seed.difficulty
FROM (VALUES
  ('Describe a backend service you designed and the trade-offs you made.', 'Hãy mô tả một dịch vụ backend bạn đã thiết kế và các đánh đổi đã đưa ra.', 'A strong answer covers requirements, boundaries, reliability, observability and concrete trade-offs.', 'Câu trả lời tốt cần nêu yêu cầu, ranh giới hệ thống, độ tin cậy, khả năng quan sát và các đánh đổi cụ thể.', ARRAY['backend','system-design'], 'Engineering', 'intermediate'),
  ('How would you diagnose an intermittent production incident?', 'Bạn sẽ chẩn đoán một sự cố production xảy ra không liên tục như thế nào?', 'Start with impact and evidence, form hypotheses, use logs and metrics, mitigate safely, then document learning.', 'Bắt đầu từ tác động và bằng chứng, lập giả thuyết, dùng log và metric, giảm thiểu an toàn rồi ghi lại bài học.', ARRAY['backend','reliability'], 'Engineering', 'intermediate'),
  ('Explain how you would make an API change without breaking existing clients.', 'Bạn sẽ thay đổi API mà không làm hỏng client hiện tại như thế nào?', 'Discuss versioning, additive changes, contract tests, rollout, monitoring and deprecation.', 'Nêu versioning, thay đổi cộng thêm, contract test, rollout, theo dõi và loại bỏ dần.', ARRAY['api','architecture'], 'Engineering', 'beginner'),
  ('Tell us about a difficult stakeholder conversation and how you moved it forward.', 'Hãy kể về một cuộc trao đổi khó với stakeholder và cách bạn đưa nó tiến lên.', 'Look for empathy, clear framing, options, alignment and a measurable outcome.', 'Tìm sự thấu cảm, cách đặt vấn đề rõ ràng, các lựa chọn, sự đồng thuận và kết quả đo được.', ARRAY['communication','stakeholder'], 'Behavioral', 'intermediate'),
  ('What makes a product experiment trustworthy?', 'Điều gì khiến một thử nghiệm sản phẩm đáng tin cậy?', 'Cover hypothesis, success metrics, guardrails, sample quality and decision criteria.', 'Nêu giả thuyết, chỉ số thành công, chỉ số an toàn, chất lượng mẫu và tiêu chí quyết định.', ARRAY['product','analytics'], 'Product', 'intermediate'),
  ('How do you prioritize when every request appears urgent?', 'Bạn ưu tiên thế nào khi mọi yêu cầu đều có vẻ khẩn cấp?', 'Explain impact, urgency, reversibility, dependencies and transparent communication.', 'Giải thích tác động, tính khẩn cấp, khả năng đảo ngược, phụ thuộc và giao tiếp minh bạch.', ARRAY['prioritization','leadership'], 'Behavioral', 'beginner')
) AS seed(question_en, question_vi, answer_en, answer_vi, tags, category, difficulty)
WHERE NOT EXISTS (SELECT 1 FROM question_bank_items q WHERE q.scope = 'system' AND q.question_text_en = seed.question_en);

DO $$
DECLARE
  org_id UUID;
  hr_id UUID;
  v_campaign_id UUID;
  v_candidate_id UUID;
BEGIN
  SELECT id INTO org_id FROM organizations WHERE slug = 'example-corp';
  SELECT id INTO hr_id FROM users WHERE email = 'hr@example.com';
  IF org_id IS NULL OR hr_id IS NULL THEN
    RAISE EXCEPTION 'Development accounts must be seeded before demo data';
  END IF;

  SELECT id INTO v_campaign_id FROM campaigns
  WHERE organization_id = org_id AND title = 'Demo Backend Engineer';
  IF v_campaign_id IS NULL THEN
    INSERT INTO campaigns (organization_id, title, company_context, language_preference, expires_at, status, created_by)
    VALUES (org_id, 'Demo Backend Engineer', 'A collaborative engineering team building thoughtful hiring tools.', 'en', NOW() + INTERVAL '30 days', 'draft', hr_id)
    RETURNING id INTO v_campaign_id;
  END IF;

  SELECT id INTO v_candidate_id FROM candidates WHERE organization_id = org_id AND email = 'alex.morgan@example.test';
  IF v_candidate_id IS NULL THEN
    INSERT INTO candidates (organization_id, email, full_name, phone)
    VALUES (org_id, 'alex.morgan@example.test', 'Alex Morgan', '+1 555 0100')
    RETURNING id INTO v_candidate_id;
  END IF;
  INSERT INTO campaign_candidates (campaign_id, candidate_id)
  VALUES (v_campaign_id, v_candidate_id) ON CONFLICT (campaign_id, candidate_id) DO NOTHING;
  IF NOT EXISTS (SELECT 1 FROM invites i WHERE i.campaign_id = v_campaign_id AND i.candidate_id = v_candidate_id) THEN
    INSERT INTO invites (campaign_id, candidate_id, token, expires_at)
    VALUES (v_campaign_id, v_candidate_id, 'demo-backend-alex-2026', NOW() + INTERVAL '30 days');
  END IF;
END $$;
