# 06. Cơ sở dữ liệu và sơ đồ ERD

> *Chương này trình bày thiết kế dữ liệu của hệ thống ở trạng thái hiện tại, đối chiếu
> trực tiếp với các tệp migration trong `docker/init-db/`. Mục tiêu là vừa mô tả cấu
> trúc, vừa lý giải các quyết định lược đồ có ảnh hưởng đến độ tin cậy, tính bất biến
> của dữ liệu, và khả năng vận hành độc lập giữa các thành phần.*

Nguồn: 33 tệp SQL trong `docker/init-db/` (`00-temporal-db.sql` đến
`31-update-tts-first-chunk-cadence.sql`), chạy tuần tự theo tên tệp bởi entrypoint của
PostgreSQL. Migration **không dùng công cụ ORM**, mỗi tệp là một bước cộng dồn, có
`CREATE TABLE IF NOT EXISTS` hoặc `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` để đảm bảo
idempotent.

## 6.1. Thông tin chung

| Hạng mục | Giá trị |
|----------|---------|
| Hệ quản trị | PostgreSQL 16 (image `postgres:16-alpine`) |
| Database | `interview_platform` |
| User ứng dụng | `interview` |
| User cho Temporal | `temporal` (tạo trong `01-schema.sql` với quyền `CREATEDB`) |
| Extension | `pgcrypto` (bật trong `07-system-template-owner.sql` và `docker/seed/10-seed-accounts.sql`) |
| Sinh khoá chính | `gen_random_uuid()` cho toàn bộ bảng dùng `UUID PRIMARY KEY` |
| Kiểu thời gian | `TIMESTAMPTZ` toàn hệ thống, mặc định `NOW()` |
| Lớp truy cập | SQL thuần qua `pg.Pool` (Node.js), `lib/pq` (Go), `psycopg2` (Python) — **không dùng ORM** |
| Tổng số bảng | **54** (không tính schema riêng của Temporal) |

Bảng `rate_limit_config` được tạo ở `01-schema.sql` và **vẫn được giữ lại**:
`03-hr-campaign-schema.sql` có chú thích rõ giữ bảng này (RateLimitService còn nạp
endpoint pattern từ Postgres, cửa sổ đếm thực thi bằng Redis), và
`13-question-bank-recommend-indexes.sql` tạo lại bảng nếu volume cũ bị mất.

Bảng `refresh_tokens` **đã bị xoá** ở `11-drop-refresh-tokens.sql`; `01-schema.sql`
không còn tạo bảng này. Refresh token chỉ nằm ở Redis.

## 6.2. Phân nhóm bảng

| Nhóm | Bảng |
|------|------|
| **Danh tính** (2) | `users`, `profiles` |
| **Tổ chức** (3) | `organizations`, `organization_members`, `candidates` |
| **Tài liệu** (2) | `cv_documents`, `job_descriptions` |
| **Phân tích CV** (4) | `cv_analysis_results`, `cv_structured_data`, `cv_jd_match_results`, `job_roles` |
| **Skill graph** (3) | `skills`, `skill_synonyms`, `skill_relations` (migration 14) |
| **Nhập CV theo lô** (2) | `cv_import_batches`, `cv_import_items` |
| **Chiến dịch** (4) | `campaigns`, `campaign_candidates`, `campaign_questions`, `question_bank_items` |
| **Thư mời** (1) | `invites` |
| **Buổi phỏng vấn** (4) | `interview_sessions`, `interview_qa`, `consents`, `interview_answer_submissions` (migration 19/20/22) |
| **Media và proctoring** (7) | `interview_media`, `media_upload_reservations`, `session_media_manifests`, `observable_signals`, `session_interrupt_events`, `technical_media_events`, `technical_reports` |
| **Chấm điểm** (2) | `evaluation_runs`, `evaluation_results` |
| **Liêm chính** (1) | `integrity_reports` |
| **Rich media** (3) | `interview_sentence_chapters`, `interview_pip_media`, `rich_media_jobs` (migration 22) |
| **Hạ tầng sự kiện** (3) | `outbox_events`, `processed_events`, `event_dead_letters` (migration 24) |
| **Cấu hình / vận hành** (2) | `platform_settings` (migration 16/18/21/23/31), `rate_limit_config` |
| **Phân phối email** (3) | `email_deliveries`, `mail_outbox`, `email_webhook_events` (migration 26) |
| **Giám sát mail worker** (1) | `mail_worker_heartbeats` (migration 27) |
| **Soạn thảo email** (6) | `mail_designs`, `mail_design_versions`, `system_mail_templates`, `organization_mail_designs`, `mail_custom_templates`, `campaign_mails` (migration 28, 30) |
| **Audit** (1) | `audit_logs` |

## 6.3. Sơ đồ ERD Tổng quát và Kiến trúc Miền dữ liệu

Hệ thống lưu trữ 54 bảng hoạt động trong cơ sở dữ liệu `interview_platform`, được chia thành **7 miền nghiệp vụ (Bounded Contexts)** chặt chẽ. Dưới đây là sơ đồ kiến trúc dữ liệu toàn cảnh và sơ đồ ERD tổng quát thể hiện đầy đủ các thực thể và quan hệ liên kết xuyên suốt hệ thống.

### 6.3.1. Sơ đồ Kiến trúc Miền dữ liệu (High-Level Bounded Context Data Map)

```mermaid
flowchart TD
    subgraph D1["1. Danh tính & Tổ chức (Identity & Org)"]
        users["users / profiles"]
        orgs["organizations / organization_members"]
        cand["candidates"]
    end

    subgraph D2["2. Tài liệu, CV Analysis & Kỹ năng (CV & Skills)"]
        cv["cv_documents / cv_import_batches / cv_import_items"]
        cva["cv_analysis_results / cv_structured_data"]
        match["cv_jd_match_results / job_roles"]
        skills["skills / skill_synonyms / skill_relations"]
    end

    subgraph D3["3. Chiến dịch & Tuyển dụng (Campaigns & Invites)"]
        jd["job_descriptions"]
        camp["campaigns / campaign_candidates / campaign_questions"]
        qbank["question_bank_items"]
        inv["invites"]
    end

    subgraph D4["4. Buổi phỏng vấn & Relay (Interview & Submissions)"]
        sess["interview_sessions / consents"]
        qa["interview_qa"]
        subm["interview_answer_submissions"]
    end

    subgraph D5["5. Media, Giám sát & Chấm điểm (Proctoring & AI Media)"]
        media["interview_media / media_upload_reservations / session_media_manifests"]
        proc["observable_signals / session_interrupt_events / technical_*"]
        eval["evaluation_runs / evaluation_results / integrity_reports"]
        rich["interview_sentence_chapters / interview_pip_media / rich_media_jobs"]
    end

    subgraph D6["6. Hệ thống Email (Unified Mail Context)"]
        mdes["mail_designs / mail_design_versions / system_mail_templates"]
        morg["organization_mail_designs / mail_custom_templates / campaign_mails"]
        mdel["email_deliveries / mail_outbox / email_webhook_events / mail_worker_heartbeats"]
    end

    subgraph D7["7. Hạ tầng Sự kiện & Cấu hình (Infra & Settings)"]
        evt["outbox_events / processed_events / event_dead_letters"]
        cfg["platform_settings / rate_limit_config / audit_logs"]
    end

    %% Cross-Domain Connections
    users --> orgs
    orgs --> cand
    users --> cv
    cand --> cv
    cv --> cva
    cva --> match
    skills -.-> match
    jd --> match
    jd --> camp
    cand --> camp
    qbank --> camp
    camp --> inv
    inv --> sess
    cand --> sess
    sess --> qa
    qa --> subm
    sess --> media
    sess --> proc
    sess --> eval
    sess --> rich
    camp --> morg
    inv --> mdel
    morg --> mdel
    qa -.-> evt
    subm -.-> evt
```

### 6.3.2. Sơ đồ ERD Tổng quát Toàn hệ thống (Comprehensive Global ERD)

Sơ đồ ERD dưới đây mô tả đầy đủ toàn bộ 54 bảng hoạt động trong cơ sở dữ liệu và các mối liên kết khoá ngoại (Foreign Key) giữa các miền nghiệp vụ:

```mermaid
erDiagram
    %% ==========================================
    %% 1. MIỀN DANH TÍNH & TỔ CHỨC
    %% ==========================================
    users ||--|| profiles : "user_id"
    users ||--o{ organization_members : "user_id"
    users ||--o{ candidates : "user_id"
    users ||--o{ cv_documents : "uploaded_by"
    users ||--o{ job_descriptions : "created_by"
    users ||--o{ interview_sessions : "user_id"
    users ||--o{ consents : "user_id"
    users ||--o{ interview_answer_submissions : "user_id"
    users ||--o{ mail_designs : "created_by"
    users |o--o{ platform_settings : "updated_by"

    organizations ||--o{ organization_members : "org_id"
    organizations ||--o{ candidates : "organization_id"
    organizations ||--o{ campaigns : "organization_id"
    organizations ||--o{ question_bank_items : "organization_id (nullable)"
    organizations ||--o{ cv_import_batches : "organization_id"
    organizations ||--o{ organization_mail_designs : "organization_id"
    organizations ||--o{ mail_custom_templates : "organization_id"
    organizations ||--o{ email_deliveries : "organization_id"

    %% ==========================================
    %% 2. MIỀN TÀI LIỆU, PHÂN TÍCH CV & KỸ NĂNG
    %% ==========================================
    cv_documents ||--o{ cv_analysis_results : "cv_document_id"
    cv_documents ||--o{ cv_structured_data : "cv_document_id"
    cv_documents ||--o{ cv_jd_match_results : "cv_document_id"
    job_descriptions ||--o{ cv_jd_match_results : "job_description_id"
    job_roles ||--o{ cv_jd_match_results : "role_id"

    skills ||--o{ skill_synonyms : "skill_id"
    skills ||--o{ skill_relations : "skill_id"
    skills ||--o{ skill_relations : "related_skill_id"

    cv_import_batches ||--o{ cv_import_items : "batch_id"
    cv_documents |o--o{ cv_import_items : "cv_document_id"
    candidates |o--o{ cv_import_items : "created_candidate_id"

    %% ==========================================
    %% 3. MIỀN CHIẾN DỊCH & THƯ MỜI
    %% ==========================================
    job_descriptions ||--o{ campaigns : "job_description_id"
    campaigns ||--o{ campaign_candidates : "campaign_id"
    campaigns ||--o{ campaign_questions : "campaign_id"
    campaigns ||--o{ invites : "campaign_id"
    campaigns ||--o{ interview_sessions : "campaign_id"
    campaigns ||--o{ cv_import_batches : "campaign_id"
    campaigns ||--o{ cv_import_items : "campaign_id"
    campaigns ||--o| campaign_mails : "campaign_id"
    campaigns ||--o{ email_deliveries : "campaign_id"

    candidates ||--o{ campaign_candidates : "candidate_id"
    candidates ||--o{ invites : "candidate_id"
    candidates ||--o{ interview_sessions : "candidate_id"
    candidates ||--o{ cv_documents : "candidate_id"
    candidates |o--o{ email_deliveries : "candidate_id"

    cv_documents |o--o{ campaign_candidates : "cv_document_id"
    question_bank_items |o--o{ campaign_questions : "source_question_id"
    invites |o--o| interview_sessions : "invite_id"
    invites |o--o{ email_deliveries : "invite_id"

    %% ==========================================
    %% 4. MIỀN BUỔI PHỎNG VẤN & TRẢ LỜI BỀN VỮNG
    %% ==========================================
    job_descriptions ||--o{ interview_sessions : "job_description_id"
    cv_documents |o--o{ interview_sessions : "cv_document_id"
    interview_sessions ||--o{ consents : "session_id"
    interview_sessions ||--o{ interview_qa : "session_id"
    interview_sessions ||--o{ interview_answer_submissions : "session_id"
    interview_qa |o--o| interview_answer_submissions : "qa_id"

    %% ==========================================
    %% 5. MEDIA, PROCTORING, ĐÁNH GIÁ & RICH MEDIA
    %% ==========================================
    interview_sessions ||--o{ interview_media : "session_id"
    interview_sessions ||--o{ media_upload_reservations : "session_id"
    interview_sessions ||--o{ session_media_manifests : "session_id"
    interview_sessions ||--o{ observable_signals : "session_id"
    interview_sessions ||--o{ session_interrupt_events : "session_id"
    interview_sessions ||--o{ technical_media_events : "session_id"
    interview_sessions ||--o| technical_reports : "session_id"
    interview_sessions ||--o{ evaluation_runs : "session_id"
    interview_sessions ||--o{ evaluation_results : "session_id"
    interview_sessions ||--o| integrity_reports : "session_id"
    interview_sessions ||--o{ interview_sentence_chapters : "session_id"
    interview_sessions ||--o| interview_pip_media : "session_id"
    interview_sessions ||--o| rich_media_jobs : "session_id"

    interview_media |o--o{ interview_qa : "video_segment_id"
    evaluation_runs ||--o{ evaluation_results : "run_id"

    %% ==========================================
    %% 6. MIỀN EMAIL (MAIL BOUNDED CONTEXT)
    %% ==========================================
    mail_designs ||--o{ mail_design_versions : "design_id"
    mail_design_versions |o--o{ system_mail_templates : "design_version_id"
    mail_design_versions |o--o{ organization_mail_designs : "source"
    mail_design_versions |o--o{ mail_custom_templates : "source_design_version_id"
    mail_design_versions |o--o{ campaign_mails : "source_design_version_id"
    organization_mail_designs |o--o{ mail_custom_templates : "source_organization_design_id"
    organization_mail_designs |o--o{ campaign_mails : "source_organization_design_id"
    mail_custom_templates |o--o{ campaign_mails : "source_custom_template_id"

    email_deliveries ||--o| mail_outbox : "delivery_id"
    email_deliveries ||--o{ email_webhook_events : "provider_message_id"

    %% ==========================================
    %% 7. HẠ TẦNG SỰ KIỆN, OUTBOX & DEAD LETTER
    %% ==========================================
    outbox_events ||--o{ event_dead_letters : "DLQ khi retry > 5"
```

## 6.4. Sơ đồ ERD — Miền Danh tính và Tổ chức

```mermaid
erDiagram
    users {
        UUID id PK "gen_random_uuid()"
        VARCHAR255 email UK "NOT NULL"
        VARCHAR255 password_hash "NOT NULL, bcrypt cost 10"
        TEXT_ARRAY roles "NOT NULL, DEFAULT '{candidate}'"
        TIMESTAMPTZ created_at "NOT NULL, NOW()"
        TIMESTAMPTZ updated_at "NOT NULL, NOW()"
    }

    profiles {
        UUID id PK
        UUID user_id FK,UK "NOT NULL, CASCADE"
        VARCHAR255 full_name "NOT NULL"
        VARCHAR50 phone "NULL"
        TEXT bio "NULL"
        TEXT_ARRAY skills "NULL"
        INTEGER experience_years "NULL"
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    organizations {
        UUID id PK
        VARCHAR255 name "NOT NULL"
        VARCHAR255 slug UK "NOT NULL"
        VARCHAR255 email_domain "NULL, idx (migration 04)"
        TIMESTAMPTZ created_at
    }

    organization_members {
        UUID id PK
        UUID org_id FK "NOT NULL, CASCADE"
        UUID user_id FK "NOT NULL, CASCADE, idx"
        VARCHAR20 role "CHECK IN (owner, hr)"
        TIMESTAMPTZ created_at
    }

    candidates {
        UUID id PK
        UUID organization_id FK "NOT NULL, CASCADE, idx"
        VARCHAR255 email "NOT NULL"
        VARCHAR255 full_name "NOT NULL"
        VARCHAR50 phone "NULL"
        UUID user_id FK "NULL, SET NULL"
        TIMESTAMPTZ created_at
    }

    users ||--|| profiles : ""
    users ||--o{ organization_members : ""
    organizations ||--o{ organization_members : ""
    organizations ||--o{ candidates : ""
    users |o--o{ candidates : ""
```

**Ràng buộc UNIQUE tổ hợp**

| Bảng | Ràng buộc | Ý nghĩa nghiệp vụ |
|------|-----------|-------------------|
| `organization_members` | `UNIQUE (org_id, user_id)` | Một người một vai trò trong một tổ chức |
| `candidates` | `UNIQUE (organization_id, email)` | Một email là một ứng viên duy nhất trong tổ chức |

**Không còn bảng `refresh_tokens`** — Bảng này đã bị xoá ở `11-drop-refresh-tokens.sql`
và `01-schema.sql` không còn tạo nó. `AuthService` lưu refresh token trong **Redis** qua
`RefreshTokenStore` (khoá `refresh_token:{sha256(token)}`, TTL do Redis quản lý). Chi tiết
ở [tài liệu 07, mục 7.3](./07-api-rest.md).

**Tài khoản mẫu** (`docker/seed/10-seed-accounts.sql`, chỉ áp dụng khi `SEED_DEMO_DATA=true` — mặc định `false`; idempotent, dùng `crypt(..., gen_salt('bf',10))`):

| Email | Mật khẩu | `users.roles` | Vai trò tổ chức |
|-------|----------|---------------|-----------------|
| `hr@example.com` | `Hr@123456` | `{recruiter}` | `hr` |
| `admin@example.com` | `Admin@123456` | `{admin, recruiter}` | `owner` |

Tổ chức mẫu: tái dùng tổ chức đầu tiên nếu có, ngược lại tạo `Example Corp` / slug
`example-corp` / domain `example.com`.

## 6.5. Sơ đồ ERD — Miền Tài liệu và Phân tích CV

```mermaid
erDiagram
    cv_documents {
        UUID id PK
        UUID user_id FK "NOT NULL, CASCADE"
        VARCHAR500 minio_path "NOT NULL"
        VARCHAR255 original_filename "NULL"
        BIGINT file_size "NOT NULL"
        TIMESTAMPTZ upload_timestamp "NOT NULL"
        VARCHAR50 processing_status "NOT NULL, DEFAULT pending"
        JSONB structured_data "NULL"
        UUID organization_id FK "NULL, SET NULL (migration 03)"
        UUID candidate_id FK "NULL, SET NULL (migration 03)"
        TIMESTAMPTZ created_at
    }

    job_descriptions {
        UUID id PK
        UUID user_id FK "NOT NULL"
        VARCHAR255 title "NOT NULL"
        TEXT description_text "NOT NULL"
        VARCHAR50 analysis_status "NOT NULL, DEFAULT pending"
        JSONB competencies "NULL"
        TIMESTAMPTZ created_at
    }

    cv_analysis_results {
        UUID id PK
        UUID user_id "NOT NULL (không có FK)"
        UUID file_id "NOT NULL (không có FK)"
        VARCHAR2 language "NOT NULL, DEFAULT en"
        JSONB analysis_data "NOT NULL"
        TIMESTAMPTZ created_at
    }

    cv_structured_data {
        UUID id PK
        UUID file_id UK "NOT NULL, idx"
        UUID user_id "NOT NULL"
        JSONB structured_data "NOT NULL"
        TIMESTAMPTZ created_at
    }

    cv_jd_match_results {
        UUID id PK
        UUID user_id "NOT NULL"
        UUID file_id "NOT NULL"
        VARCHAR20 mode "NOT NULL: by_title | by_jd_text"
        JSONB match_result "NOT NULL"
        VARCHAR2 language "NOT NULL, DEFAULT en"
        TIMESTAMPTZ created_at
    }

    job_roles {
        UUID id PK
        TEXT role_id UK "NOT NULL"
        TEXT name "NOT NULL"
        TEXT domain "NOT NULL, DEFAULT '', idx"
        TEXT_ARRAY keywords "NOT NULL, DEFAULT {}, GIN idx"
        TEXT focus_areas "NOT NULL, DEFAULT ''"
        TEXT_ARRAY required_skills "NOT NULL, DEFAULT {}"
        TEXT_ARRAY preferred_skills "NOT NULL, DEFAULT {}"
        TEXT source "NOT NULL, DEFAULT custom"
        TIMESTAMPTZ created_at
    }

    users ||--o{ cv_documents : ""
    users ||--o{ job_descriptions : ""
    cv_documents |o..o| cv_analysis_results : "file_id (không FK)"
    cv_documents |o..o| cv_structured_data : "file_id (không FK)"
    cv_documents |o..o| cv_jd_match_results : "file_id (không FK)"
```

**Ràng buộc UNIQUE**

| Bảng | Ràng buộc | Ý nghĩa |
|------|-----------|---------|
| `cv_analysis_results` | `UNIQUE (user_id, file_id, language)` | Một kết quả phân tích cho mỗi CV mỗi ngôn ngữ |
| `cv_structured_data` | `UNIQUE (file_id)` | Một bản đệm dữ liệu cấu trúc cho mỗi CV |
| `cv_jd_match_results` | `UNIQUE (file_id, user_id)` | Một kết quả đối sánh cho mỗi cặp CV–người dùng |

**Điểm cần lưu ý về tính toàn vẹn** — Ba bảng `cv_analysis_results`,
`cv_structured_data`, `cv_jd_match_results` **không có khoá ngoại** trỏ tới `cv_documents`
hay `users`, dù cột tên là `file_id` / `user_id`. Nguyên nhân có thể thấy từ kiến trúc:
các bảng này do AI Service ghi (dịch vụ khác, không dùng cùng migration owner), và
`01-schema.sql` ghi chú `cv_analysis_results` là "stored by AI Service, read by API Gateway".
Hệ quả: xoá `cv_documents` **không** tự động xoá các bản ghi phân tích tương ứng.

## 6.6. Sơ đồ ERD — Miền Chiến dịch và Thư mời

```mermaid
erDiagram
    campaigns {
        UUID id PK
        UUID organization_id FK "NOT NULL, CASCADE, idx"
        VARCHAR255 title "NOT NULL"
        UUID job_description_id FK "NULL, SET NULL"
        TEXT company_context "NOT NULL, DEFAULT ''"
        VARCHAR2 language_preference "CHECK IN (en, vi), DEFAULT en"
        TIMESTAMPTZ expires_at "NULL"
        VARCHAR20 status "CHECK IN (draft, published, closed), DEFAULT draft"
        BOOLEAN screen_record_optional "NOT NULL, DEFAULT FALSE"
        UUID created_by FK "NOT NULL"
        TIMESTAMPTZ created_at
    }

    campaign_candidates {
        UUID id PK
        UUID campaign_id FK "NOT NULL, CASCADE"
        UUID candidate_id FK "NOT NULL, CASCADE"
        UUID cv_document_id FK "NULL, SET NULL"
        VARCHAR30 status "CHECK IN (PENDING, IN_PROGRESS, COMPLETED, EXPIRED, REVOKED)"
        TIMESTAMPTZ created_at
    }

    campaign_questions {
        UUID id PK
        UUID campaign_id FK "NOT NULL, CASCADE"
        UUID question_bank_item_id FK "NULL, SET NULL"
        TEXT question_text "NOT NULL"
        TEXT expected_answer "NOT NULL, DEFAULT ''"
        VARCHAR2 language "CHECK IN (en, vi), DEFAULT en"
        VARCHAR20 source "CHECK IN (hr, cv_verify, system)"
        INTEGER sort_order "NOT NULL, DEFAULT 0"
        JSONB rubric "NOT NULL, DEFAULT {}"
        TIMESTAMPTZ created_at
    }

    question_bank_items {
        UUID id PK
        UUID organization_id FK "NULL sau migration 04, CASCADE, idx"
        VARCHAR20 scope "CHECK IN (system, organization), DEFAULT organization, idx"
        TEXT question_text_en "NOT NULL, DEFAULT ''"
        TEXT question_text_vi "NOT NULL, DEFAULT ''"
        TEXT expected_answer_en "NOT NULL, DEFAULT ''"
        TEXT expected_answer_vi "NOT NULL, DEFAULT ''"
        TEXT_ARRAY tags "NOT NULL, DEFAULT {}, GIN idx"
        VARCHAR100 category "NULL (migration 04)"
        VARCHAR20 difficulty "NULL (migration 04)"
        TIMESTAMPTZ created_at
    }

    invites {
        UUID id PK
        UUID campaign_id FK "NOT NULL, CASCADE, idx"
        UUID candidate_id FK "NOT NULL, CASCADE"
        VARCHAR64 token UK "NOT NULL, idx, 32 byte base64url"
        VARCHAR20 status "CHECK IN (PENDING, IN_PROGRESS, COMPLETED, EXPIRED, REVOKED)"
        TIMESTAMPTZ expires_at "NOT NULL"
        UUID session_id FK "NULL, SET NULL"
        JSONB questions_snapshot "NOT NULL, DEFAULT [] (migration 08)"
        TIMESTAMPTZ created_at
        TIMESTAMPTZ consumed_at "NULL"
    }

    cv_import_batches {
        UUID id PK
        UUID campaign_id FK "NOT NULL, CASCADE, idx"
        UUID organization_id FK "NOT NULL, CASCADE"
        UUID created_by FK "NOT NULL"
        VARCHAR20 status "CHECK IN (open, processing, completed, failed)"
        TIMESTAMPTZ created_at
    }

    cv_import_items {
        UUID id PK
        UUID batch_id FK "NOT NULL, CASCADE, idx"
        UUID campaign_id FK "NOT NULL, CASCADE, idx"
        UUID cv_document_id FK "NULL, SET NULL"
        UUID file_id "NULL, idx (migration 05)"
        VARCHAR255 original_filename "NULL"
        VARCHAR30 status "CHECK 8 giá trị"
        VARCHAR255 extracted_email "NULL"
        VARCHAR255 extracted_full_name "NULL"
        VARCHAR50 extracted_phone "NULL"
        TEXT_ARRAY extracted_skills "NOT NULL, DEFAULT {}"
        JSONB structured_preview "NOT NULL, DEFAULT {}"
        UUID candidate_id FK "NULL, SET NULL"
        TEXT error_message "NULL"
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    organizations ||--o{ campaigns : ""
    campaigns ||--o{ campaign_candidates : ""
    campaigns ||--o{ campaign_questions : ""
    campaigns ||--o{ invites : ""
    campaigns ||--o{ cv_import_batches : ""
    campaigns ||--o{ cv_import_items : ""
    question_bank_items |o--o{ campaign_questions : ""
    cv_import_batches ||--o{ cv_import_items : ""
```

**Ràng buộc UNIQUE và index đặc biệt**

| Bảng | Ràng buộc / index | Ghi chú |
|------|-------------------|---------|
| `campaign_candidates` | `UNIQUE (campaign_id, candidate_id)` | Một ứng viên xuất hiện một lần trong chiến dịch |
| `campaign_questions` | `idx_campaign_questions_campaign (campaign_id, sort_order)` | Index thường (migration 03) |
| `campaign_questions` | `idx_campaign_questions_order (campaign_id, sort_order)` **UNIQUE** | Migration 04 — chống hai câu cùng thứ tự |
| `invites` | `token` **UNIQUE** + `idx_invites_token` | Tra cứu bằng token |

**Trạng thái `cv_import_items.status`** — 8 giá trị: `pending_upload`, `uploaded`,
`extracting`, `ready`, `needs_review`, `confirmed`, `failed`, `duplicate`.

## 6.7. Sơ đồ ERD — Miền Buổi phỏng vấn

```mermaid
erDiagram
    interview_sessions {
        UUID id PK
        UUID user_id FK "NOT NULL"
        UUID job_description_id FK "NOT NULL"
        UUID cv_document_id FK "NULL"
        VARCHAR2 language_preference "CHECK IN (en, vi), DEFAULT en"
        VARCHAR50 status "DEFAULT created (app enforced; xem danh sách dưới)"
        TIMESTAMPTZ started_at "NULL"
        TIMESTAMPTZ completed_at "NULL"
        INTEGER duration_seconds "NULL"
        DECIMAL_3_1 overall_score "NULL"
        JSONB summary "NULL"
        UUID campaign_id FK "NULL, SET NULL (migration 03)"
        UUID candidate_id FK "NULL, SET NULL (migration 03)"
        UUID invite_id FK "NULL, SET NULL (migration 03)"
        INTEGER attempt_count "NOT NULL, DEFAULT 0 (migration 06)"
        INTEGER max_attempts "NOT NULL, DEFAULT 3 (migration 06)"
        INTEGER current_question_index "NOT NULL, DEFAULT 0 (migration 06)"
        INTEGER media_manifest_revision "NOT NULL, DEFAULT 0 (migration 06)"
        TIMESTAMPTZ paused_at "NULL (migration 06)"
        TEXT last_interrupt_reason "NULL (migration 06)"
        JSONB coverage_json "NULL (migration 15) — ma trận phủ Evidence Hunter"
        TIMESTAMPTZ created_at
    }

    interview_qa {
        UUID id PK
        UUID session_id FK "NOT NULL, CASCADE"
        INTEGER question_index "NOT NULL"
        TEXT question_text "NOT NULL"
        TEXT answer_text "NULL"
        VARCHAR500 answer_audio_path "NULL"
        DECIMAL_3_1 score "NULL"
        JSONB feedback "NULL"
        TEXT answer_summary "NULL (migration 03)"
        JSONB semantic_match "NULL (migration 03)"
        VARCHAR30 expected_answer_fit "NULL (migration 03)"
        UUID video_segment_id FK "NULL, SET NULL (migration 03)"
        VARCHAR20 question_source "DEFAULT hr (migration 03)"
        JSONB expected_concepts "NOT NULL, DEFAULT [] (migration 15)"
        TIMESTAMPTZ created_at
    }

    consents {
        UUID id PK
        UUID session_id FK "NOT NULL, CASCADE"
        UUID user_id FK "NOT NULL, CASCADE"
        BOOLEAN mic "NOT NULL, DEFAULT FALSE"
        BOOLEAN camera "NOT NULL, DEFAULT FALSE"
        BOOLEAN screen "NOT NULL, DEFAULT FALSE"
        BOOLEAN llm_processing "NOT NULL, DEFAULT FALSE"
        INTEGER retention_days "NOT NULL, DEFAULT 90"
        TIMESTAMPTZ accepted_at "NOT NULL, NOW()"
    }

    interview_sessions ||--o{ interview_qa : ""
    interview_sessions ||--o{ consents : ""
    users ||--o{ consents : ""
```

**Giá trị `interview_sessions.status`** — Không dùng enum SQL; giá trị do ứng dụng thực thi.
`COMMENT ON COLUMN` trong migration `06` liệt kê 10 giá trị:

```
created | interviewing | paused | awaiting_media | evaluating
| completed | forfeited | media_failed | evaluation_failed | system_failed
```

Ngoài ra migration `17-interview-workflow-recovery.sql` bổ sung trạng thái trung gian
`starting` (có partial index để đối soát/khởi động lại workflow Temporal); API Gateway
đặt `starting` khi bắt đầu và chuyển sang `interviewing` sau khi Temporal xác nhận.

**Ràng buộc quan trọng**

| Bảng | Ràng buộc | Mục đích |
|------|-----------|----------|
| `interview_qa` | `UNIQUE INDEX idx_interview_qa_session_question (session_id, question_index)` | Chống trùng câu trả lời; là khoá cho UPSERT ở `submitAnswer` và `handleSessionCompleted` |
| `consents` | `UNIQUE (session_id, user_id)` | Một bản ghi đồng ý cho mỗi cặp ứng viên - phiên phỏng vấn |

**Bảng `consents` và cơ chế Authoritative Consent Persistence**:
Bảng `consents` được tạo trong migration `03` và lưu trữ sự đồng ý pháp lý của ứng viên:
- Cột: `id` (UUID PK), `session_id` (UUID FK cascade), `user_id` (UUID FK cascade), `mic` (BOOLEAN), `camera` (BOOLEAN), `screen` (BOOLEAN), `llm_processing` (BOOLEAN), `retention_days` (INTEGER, mặc định 90), `accepted_at` (TIMESTAMPTZ, mặc định `NOW()`).
- Ràng buộc: `UNIQUE (session_id, user_id)` ngăn chặn bản ghi trùng lặp và loại bỏ khả năng rò rỉ quyền chéo phiên.
- Xác thực bền vững: `InterviewLifecycleRepository.hasValidConsent(client, sessionId, userId)` truy vấn bảng này để kiểm tra xem cả 4 cờ (`mic`, `camera`, `screen`, `llm_processing`) đều bằng `true`.
- Toàn bộ các điểm vào/phục hồi phiên (`invites.claim()`, `interview.startInterview()`, `interview.getCheckpoint()`, `proctoring.resumeSession()`) đều dựa trên kết quả của `hasValidConsent()`. Khi ứng viên bị ngắt kết nối và quay lại, giao diện frontend nhận được cờ `has_consent = true` và tự động bỏ qua màn hình yêu cầu đồng thuận lại.

**Quan hệ vòng giữa `invites` và `interview_sessions`** — `invites.session_id` trỏ tới
`interview_sessions.id`, đồng thời `interview_sessions.invite_id` trỏ ngược lại
`invites.id`. Cả hai đều `NULL`-able và `ON DELETE SET NULL`, nên không gây khoá chết khi
xoá. `invites` được tạo ở migration `03` sau khi `interview_sessions` đã tồn tại, còn
cột `invite_id` được thêm bằng `ALTER TABLE` ở cuối cùng migration đó.

## 6.8. Sơ đồ ERD — Miền Media, Proctoring và Chấm điểm

```mermaid
erDiagram
    interview_media {
        UUID id PK
        UUID session_id FK "NOT NULL, CASCADE"
        INTEGER question_index "NOT NULL, DEFAULT 0"
        VARCHAR20 media_type "CHECK IN (audio, video, screen, tts) — tts thêm ở migration 12"
        VARCHAR500 minio_path "NOT NULL"
        INTEGER start_ms "NOT NULL, DEFAULT 0"
        INTEGER end_ms "NOT NULL, DEFAULT 0"
        TIMESTAMPTZ created_at
    }

    media_upload_reservations {
        UUID id PK
        UUID session_id FK "NOT NULL, CASCADE"
        VARCHAR20 media_type "CHECK IN (audio, video, screen, tts) — tts thêm ở migration 12"
        INTEGER question_index "NOT NULL, DEFAULT 0"
        INTEGER chunk_index "NOT NULL, DEFAULT 0"
        VARCHAR500 minio_path "NOT NULL, server sinh"
        VARCHAR20 status "CHECK IN (pending, uploaded, verified, failed)"
        BIGINT byte_size "NULL"
        TIMESTAMPTZ created_at
        TIMESTAMPTZ verified_at "NULL"
    }

    session_media_manifests {
        UUID id PK
        UUID session_id FK "NOT NULL, CASCADE"
        INTEGER revision "NOT NULL, DEFAULT 1"
        JSONB manifest "NOT NULL, DEFAULT {}"
        BOOLEAN is_complete "NOT NULL, DEFAULT FALSE"
        TIMESTAMPTZ finalized_at "NULL"
        TIMESTAMPTZ created_at
    }

    observable_signals {
        UUID id PK
        UUID session_id FK "NOT NULL, CASCADE"
        INTEGER question_index "NOT NULL, DEFAULT 0"
        VARCHAR50 signal_type "NOT NULL (danh sách chặn ở tầng app)"
        JSONB value_json "NOT NULL, DEFAULT {}"
        TIMESTAMPTZ created_at
    }

    session_interrupt_events {
        UUID id PK
        UUID session_id FK "NOT NULL, CASCADE"
        INTEGER attempt_number "NOT NULL"
        INTEGER question_index "NOT NULL, DEFAULT 0"
        TEXT_ARRAY reasons "NOT NULL, DEFAULT {}"
        JSONB client_metadata "NOT NULL, DEFAULT {}"
        TIMESTAMPTZ created_at
    }

    technical_media_events {
        UUID id PK
        UUID session_id FK "NOT NULL, CASCADE"
        INTEGER question_index "NOT NULL, DEFAULT 0"
        VARCHAR50 event_type "NOT NULL"
        JSONB value_json "NOT NULL, DEFAULT {}"
        TIMESTAMPTZ created_at
    }

    technical_reports {
        UUID id PK
        UUID session_id FK,UK "NOT NULL, CASCADE"
        DECIMAL_5_4 face_present_ratio "NULL"
        DECIMAL_5_4 camera_coverage_ratio "NULL"
        INTEGER tab_switch_count "NOT NULL, DEFAULT 0"
        INTEGER fullscreen_exit_count "NOT NULL, DEFAULT 0"
        INTEGER screen_share_stop_count "NOT NULL, DEFAULT 0"
        JSONB observations "NOT NULL, DEFAULT []"
        TEXT disclaimer "NOT NULL, DEFAULT có sẵn"
        TIMESTAMPTZ created_at
    }

    evaluation_runs {
        UUID id PK
        UUID session_id FK "NOT NULL, CASCADE"
        VARCHAR20 status "CHECK IN (pending, running, completed, failed)"
        INTEGER checkpoint_index "NOT NULL, DEFAULT 0"
        TEXT error_message "NULL"
        TIMESTAMPTZ started_at "NULL"
        TIMESTAMPTZ completed_at "NULL"
        TIMESTAMPTZ created_at
    }

    evaluation_results {
        UUID id PK
        UUID run_id FK "NOT NULL, CASCADE"
        UUID session_id FK "NOT NULL, CASCADE"
        INTEGER question_index "NOT NULL"
        DECIMAL_3_1 score "NULL"
        JSONB feedback "NULL"
        TIMESTAMPTZ created_at
    }

    integrity_reports {
        UUID id PK
        UUID session_id FK,UK "NOT NULL, CASCADE"
        DECIMAL_4_3 final_trust_score "NOT NULL, DEFAULT 1.0"
        VARCHAR16 integrity_tag "CHECK IN (GREEN, YELLOW, RED), idx"
        JSONB vision_telemetry "NOT NULL, DEFAULT {}"
        JSONB voice_biometrics "NOT NULL, DEFAULT {}"
        JSONB behavioral_cadence "NOT NULL, DEFAULT {}"
        VARCHAR64 action_taken "NOT NULL, DEFAULT NONE"
        JSONB scorecard "NOT NULL, DEFAULT {}"
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    interview_sentence_chapters {
        UUID id PK
        UUID session_id FK "NOT NULL, CASCADE"
        INTEGER question_index "NOT NULL, DEFAULT 0"
        INTEGER sentence_index "NOT NULL, DEFAULT 0"
        INTEGER start_ms "NOT NULL, DEFAULT 0"
        INTEGER end_ms "NOT NULL, DEFAULT 0"
        TEXT sentence_text "NOT NULL, DEFAULT ''"
        TIMESTAMPTZ created_at
    }

    interview_pip_media {
        UUID id PK
        UUID session_id FK,UK "NOT NULL, CASCADE"
        VARCHAR500 minio_path "NOT NULL"
        INTEGER duration_ms "NOT NULL, DEFAULT 0"
        VARCHAR32 status "CHECK IN (pending, ready, failed), DEFAULT ready"
        TEXT error_message "NULL"
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    rich_media_jobs {
        UUID session_id PK,FK "REFERENCES interview_sessions(id), CASCADE"
        INTEGER manifest_revision "NOT NULL, DEFAULT 0"
        VARCHAR20 status "CHECK: pending|processing|retry_wait|ready|failed"
        INTEGER attempt_count "NOT NULL, DEFAULT 0"
        TIMESTAMPTZ next_attempt_at "NOT NULL, NOW()"
        UUID lease_token "NULL"
        TIMESTAMPTZ lease_expires_at "NULL"
        TEXT last_error "NULL"
        TIMESTAMPTZ last_started_at "NULL"
        TIMESTAMPTZ last_completed_at "NULL"
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    interview_sessions ||--o{ interview_media : ""
    interview_sessions ||--o{ media_upload_reservations : ""
    interview_sessions ||--o{ session_media_manifests : ""
    interview_sessions ||--o{ observable_signals : ""
    interview_sessions ||--o{ session_interrupt_events : ""
    interview_sessions ||--o{ technical_media_events : ""
    interview_sessions ||--o| technical_reports : ""
    interview_sessions ||--o{ evaluation_runs : ""
    interview_sessions ||--o| integrity_reports : ""
    interview_sessions ||--o{ interview_sentence_chapters : ""
    interview_sessions ||--o| interview_pip_media : ""
    interview_sessions ||--o| rich_media_jobs : ""
    evaluation_runs ||--o{ evaluation_results : ""
```

**Ràng buộc UNIQUE**

| Bảng | Ràng buộc |
|------|-----------|
| `session_media_manifests` | `UNIQUE (session_id, revision)` |
| `evaluation_results` | `UNIQUE (run_id, question_index)` |
| `technical_reports` | `UNIQUE (session_id)` |
| `integrity_reports` | `UNIQUE (session_id)` |
| `interview_sentence_chapters` | `UNIQUE (session_id, question_index, sentence_index)` |
| `interview_pip_media` | `UNIQUE (session_id)` |
| `interview_media` | `UNIQUE (session_id, minio_path)` (idx migration 22) |
| `rich_media_jobs` | `PRIMARY KEY (session_id)` |

**Giá trị mặc định của `technical_reports.disclaimer`** (nguyên văn trong SQL):
"Technical observations only — not a judgment of personality, honesty, or confidence."

**Ghi chú về `evaluation_runs` / `evaluation_results`** — Hai bảng này được định nghĩa
trong migration `06` cho luồng chấm điểm theo lô. Tuy nhiên, trong mã nguồn hiện tại,
kết quả chấm điểm được ghi trực tiếp vào `interview_qa` bởi
`SessionCompletionService.handleSessionCompleted`, không đi qua hai bảng này. Không tìm
thấy đoạn mã nào ghi vào `evaluation_runs` hoặc `evaluation_results`.

## 6.9. Sơ đồ ERD — Hạ tầng sự kiện và Audit

```mermaid
erDiagram
    outbox_events {
        UUID id PK "dùng làm event_id header Kafka"
        VARCHAR100 aggregate_type "NOT NULL"
        UUID aggregate_id "NOT NULL, dùng làm Kafka key"
        VARCHAR100 event_type "NOT NULL"
        VARCHAR255 topic "NOT NULL"
        JSONB payload "NOT NULL"
        VARCHAR20 status "NOT NULL, DEFAULT pending"
        TIMESTAMPTZ next_attempt_at "NOT NULL, DEFAULT NOW() (migration 25)"
        TIMESTAMPTZ created_at "NOT NULL"
        TIMESTAMPTZ processed_at "NULL"
        INTEGER retry_count "NOT NULL, DEFAULT 0"
        TEXT error_message "NULL"
    }

    processed_events {
        VARCHAR255 event_id PK
        VARCHAR255 topic "NOT NULL"
        TIMESTAMPTZ processed_at "NOT NULL, idx cho TTL cleanup"
    }

    event_dead_letters {
        UUID id PK "gen_random_uuid() (migration 24)"
        VARCHAR64 source "NOT NULL"
        VARCHAR255 event_id "NOT NULL"
        VARCHAR255 topic "NOT NULL"
        VARCHAR100 aggregate_type "NULL"
        VARCHAR255 aggregate_id "NULL"
        VARCHAR100 event_type "NULL"
        JSONB payload "NOT NULL"
        TEXT error_message "NOT NULL"
        INTEGER retry_count "NOT NULL, DEFAULT 0"
        TIMESTAMPTZ failed_at "NOT NULL, NOW()"
        TIMESTAMPTZ resolved_at "NULL"
    }

    audit_logs {
        UUID id PK
        UUID organization_id "NULL (không có FK)"
        UUID actor_user_id "NULL (không có FK)"
        VARCHAR100 action "NOT NULL"
        VARCHAR100 entity_type "NOT NULL"
        UUID entity_id "NULL"
        JSONB payload "NOT NULL, DEFAULT {}"
        TIMESTAMPTZ created_at "NOT NULL"
    }
```

**Index và Ràng buộc**

| Index / Ràng buộc | Định nghĩa | Mục đích |
|-------|------------|----------|
| `idx_outbox_events_status_next_attempt` | `(status, next_attempt_at, created_at) WHERE status = 'pending'` | Index **bộ phận** (migration 25) — điều phối retry outbox theo thời điểm |
| `idx_processed_events_processed_at` | `(processed_at)` | Dọn dẹp theo TTL |
| `idx_event_dead_letters_pending` | `(failed_at) WHERE resolved_at IS NULL` | Index bộ phận cho các sự kiện chết chưa được xử lý |
| `event_dead_letters` | `UNIQUE (source, event_id)` | Đảm bảo tính duy nhất cho sự kiện lưu vào DLQ |
| `idx_audit_logs_org_created` | `(organization_id, created_at DESC)` | Truy vấn dòng thời gian audit theo tổ chức |

**Giá trị `outbox_events.status`** — `pending` → `processed` hoặc `failed`
(sau `MAX_RETRY_COUNT` = 5 lần, chuyển vào `event_dead_letters`).

**Ghi chú về `audit_logs`** — Bảng cố ý **không có khoá ngoại** để bản ghi audit vẫn tồn
tại sau khi thực thể gốc bị xoá.

## 6.10. Sơ đồ ERD — Skill graph, cấu hình vận hành và relay câu trả lời

```mermaid
erDiagram
    skills {
        TEXT id PK
        TEXT name "NOT NULL"
        TEXT domain "NOT NULL, DEFAULT '', idx"
        TEXT category "NOT NULL, DEFAULT '', idx"
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    skill_synonyms {
        UUID id PK
        TEXT skill_id FK "NOT NULL, CASCADE"
        TEXT synonym "NOT NULL, idx LOWER(synonym)"
    }

    skill_relations {
        UUID id PK
        TEXT skill_id FK "NOT NULL, CASCADE"
        TEXT related_skill_id FK "NOT NULL, CASCADE"
        TEXT relation_type "CHECK IN (parent, child, related)"
    }

    platform_settings {
        VARCHAR120 key PK
        TEXT value "NOT NULL"
        VARCHAR60 group_name "NOT NULL, DEFAULT general"
        VARCHAR200 label "NOT NULL, DEFAULT ''"
        TEXT description "NOT NULL, DEFAULT ''"
        VARCHAR20 type "CHECK IN (string, number, boolean, select)"
        JSONB options "NULL (cho type=select)"
        NUMERIC min_value "NULL"
        NUMERIC max_value "NULL"
        NUMERIC step "NULL"
        TIMESTAMPTZ updated_at "NOT NULL, NOW()"
        UUID updated_by FK "NULL, SET NULL"
    }

    interview_answer_submissions {
        UUID id PK
        UUID session_id FK "NOT NULL, CASCADE"
        UUID user_id FK "NOT NULL, CASCADE"
        VARCHAR255 submission_id "NOT NULL"
        CHAR64 payload_hash "NOT NULL"
        VARCHAR500 question_id "NOT NULL"
        VARCHAR500 turn_id "NULL (migration 22), Temporal-owned conversational identity"
        INTEGER question_index "NOT NULL"
        TEXT question_text "NOT NULL"
        TEXT answer_text "NOT NULL"
        VARCHAR500 answer_audio_path "NULL"
        BIGINT answer_duration_ms "NOT NULL, DEFAULT 0"
        UUID qa_id FK "NULL, SET NULL -> interview_qa"
        VARCHAR20 status "CHECK: pending|delivering|retry_wait|signaled|processed|rejected"
        VARCHAR20 workflow_status "NULL"
        VARCHAR50 applied_action "NULL"
        INTEGER signal_attempt_count "NOT NULL, DEFAULT 0"
        TIMESTAMPTZ next_attempt_at "NOT NULL, NOW()"
        TIMESTAMPTZ last_signal_at "NULL"
        UUID lease_token "NULL (migration 20)"
        TIMESTAMPTZ lease_expires_at "NULL (migration 20)"
        TIMESTAMPTZ processed_at "NULL"
        TEXT error_message "NULL"
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    skills ||--o{ skill_synonyms : "có"
    skills ||--o{ skill_relations : "skill_id"
    skills ||--o{ skill_relations : "related_skill_id"
    users |o--o{ platform_settings : "updated_by"
    interview_sessions ||--o{ interview_answer_submissions : "relay"
    users ||--o{ interview_answer_submissions : "nộp"
    interview_qa |o--o| interview_answer_submissions : "qa_id"
```

**Ràng buộc UNIQUE và index đặc biệt**

| Bảng | Ràng buộc / index | Ghi chú |
|------|-------------------|---------|
| `skills` | `id` PK dạng TEXT | Nguồn seed: `skill_graph/data/it_skills.json` (import bằng `import_skill_graph.py`) |
| `skill_synonyms` | `UNIQUE (skill_id, synonym)` + `idx LOWER(synonym)` | Chuẩn hoá tên kỹ năng cho CV analysis |
| `skill_relations` | `UNIQUE (skill_id, related_skill_id, relation_type)`, `CHECK (skill_id <> related_skill_id)` | Quan hệ parent/child/related |
| `platform_settings` | `key` PK | Cấu hình TTS/STT admin chỉnh; AI Service làm mới mỗi 60s (migration 16/18) |
| `interview_answer_submissions` | `UNIQUE (session_id, submission_id)` | Relay câu trả lời đúng-một-lần; index bộ phận `idx_answer_submissions_relay` cho các trạng thái đang xử lý (migration 19/20) |
| `interview_answer_submissions` | `idx_answer_submissions_session_turn (session_id, turn_id, created_at DESC)` | Truy vấn lịch sử theo lượt hội thoại (turn_id) (migration 22) |

**Skill graph** — Ba bảng `skills`, `skill_synonyms`, `skill_relations` là ontology kỹ năng
IT phục vụ `SkillNormalizer` trong phân tích CV. Bảng `job_roles` (migration 01) được
cùng script `import_skill_graph.py` upsert.

**Relay câu trả lời** — `interview_answer_submissions` là outbox bền vững cho đường ghi
câu trả lời: một lần nộp (theo `submission_id`) được `AnswerSubmissionRelayWorker` đẩy
sang Temporal đúng-một-lần; cột `lease_token`/`lease_expires_at` cho phép nhiều instance
Gateway giao mà không trùng. Chi tiết luồng ở [tài liệu 05, F-F4](./05-dac-ta-chuc-nang.md).

## 6.11. Miền Email (mail bounded context)

Lược đồ email được thiết kế lại hoàn toàn ở migration 26–28, thay thế mô hình "template
mutable" trước đó. Ba nguyên tắc xuyên suốt: **Postgres là nguồn sự thật**, **BullMQ chỉ
vận chuyển**, **mọi nội dung gửi đi đều là bản chụp bất biến** (snapshot).

```mermaid
erDiagram
    organizations ||--o{ email_deliveries : "sở hữu"
    invites |o--o{ email_deliveries : "được gửi qua"
    campaigns |o--o{ email_deliveries : "thuộc chiến dịch"
    candidates |o--o{ email_deliveries : "nhận"
    users |o--o{ email_deliveries : "tạo"
    email_deliveries ||--o| mail_outbox : "có 1 hàng đợi"
    email_deliveries ||--o{ email_webhook_events : "được cập nhật bởi"

    mail_designs ||--o{ mail_design_versions : "gồm"
    mail_design_versions ||--o{ system_mail_templates : "xuất bản dưới dạng"
    mail_designs ||--o{ organization_mail_designs : "được tổ chức lưu"
    mail_design_versions ||--o{ mail_custom_templates : "được HR dùng làm nguồn"
    mail_design_versions ||--o{ campaign_mails : "được gắn vào campaign"

    organizations ||--o{ organization_mail_designs : "sở hữu"
    organizations ||--o{ mail_custom_templates : "sở hữu"
    campaigns ||--o| campaign_mails : "cấu hình"

    email_deliveries {
        UUID id PK
        UUID organization_id FK "NOT NULL, CASCADE"
        UUID invite_id FK "NULL, SET NULL"
        UUID campaign_id FK "NULL, SET NULL"
        UUID candidate_id FK "NULL, SET NULL"
        UUID created_by FK "NULL, SET NULL"
        VARCHAR255 recipient "NOT NULL"
        VARCHAR255 sender "NOT NULL"
        VARCHAR255 reply_to "NULL"
        TEXT subject "NOT NULL"
        TEXT body "NOT NULL"
        TEXT html_body "NULL (migration 28)"
        VARCHAR50 provider "NOT NULL, DEFAULT 'resend'"
        VARCHAR255 provider_message_id "NULL"
        VARCHAR255 idempotency_key "NOT NULL UNIQUE"
        VARCHAR20 status "QUEUED|PROCESSING|SENT|DELIVERED|BOUNCED|COMPLAINED|RETRY_WAIT|FAILED"
        INTEGER attempts "NOT NULL, DEFAULT 0"
        TIMESTAMPTZ queued_at
        TIMESTAMPTZ processing_at "NULL"
        TIMESTAMPTZ sent_at "NULL"
        TIMESTAMPTZ delivered_at "NULL"
        TIMESTAMPTZ failed_at "NULL"
        TEXT last_error "NULL"
    }

    mail_outbox {
        UUID id PK
        UUID delivery_id FK,UK "NOT NULL, CASCADE"
        VARCHAR20 status "PENDING|ENQUEUED|PROCESSING|DONE|FAILED"
        INTEGER attempts "NOT NULL, DEFAULT 0"
        TIMESTAMPTZ available_at
        TIMESTAMPTZ locked_at "NULL"
        TEXT last_error "NULL"
    }

    email_webhook_events {
        UUID id PK
        VARCHAR50 provider "NOT NULL"
        VARCHAR255 provider_event_id "NOT NULL"
        VARCHAR100 event_type "NOT NULL"
        VARCHAR255 provider_message_id "NULL"
        JSONB payload "NOT NULL"
        TIMESTAMPTZ received_at
    }

    mail_designs {
        UUID id PK
        VARCHAR255 name "NOT NULL"
        VARCHAR10 language "CHECK IN (en, vi)"
        UUID created_by FK "NULL, SET NULL"
    }

    mail_design_versions {
        UUID id PK
        UUID design_id FK "NOT NULL, CASCADE"
        INTEGER version_number "CHECK > 0"
        TEXT html "NOT NULL"
        VARCHAR50 style "NOT NULL"
        VARCHAR20 status "DRAFT|RELEASED"
        UUID created_by FK
        TIMESTAMPTZ released_at "NULL"
    }

    system_mail_templates {
        UUID id PK
        VARCHAR255 name "NOT NULL"
        VARCHAR10 language "CHECK IN (en, vi)"
        UUID design_version_id FK "NOT NULL, REFERENCES mail_design_versions(id)"
        JSONB content_snapshot "{subject, body, language}"
        UUID created_by FK
    }

    organization_mail_designs {
        UUID id PK
        UUID organization_id FK "NOT NULL, CASCADE"
        VARCHAR255 name "NOT NULL"
        VARCHAR10 language "CHECK IN (en, vi)"
        VARCHAR20 source "CHECK IN (AI_GENERATED, CUSTOM)"
        TEXT html "NOT NULL"
        VARCHAR50 style "NOT NULL"
        UUID created_by FK "NULL, SET NULL"
        TIMESTAMPTZ created_at
    }

    mail_custom_templates {
        UUID id PK
        UUID organization_id FK "NOT NULL, CASCADE"
        VARCHAR255 name "NOT NULL"
        VARCHAR10 language "CHECK IN (en, vi)"
        TEXT design_html_snapshot "NOT NULL"
        JSONB content_snapshot "NOT NULL"
        UUID source_design_version_id FK "NULL, SET NULL"
        UUID source_organization_design_id FK "NULL, SET NULL"
        UUID created_by FK "NULL, SET NULL"
        TIMESTAMPTZ created_at
        TIMESTAMPTZ updated_at
    }

    campaign_mails {
        UUID campaign_id PK,FK "REFERENCES campaigns(id), CASCADE"
        UUID organization_id FK "NOT NULL, CASCADE"
        TEXT design_html_snapshot "NOT NULL"
        JSONB content_snapshot "NOT NULL"
        UUID source_design_version_id FK "NULL, SET NULL"
        UUID source_organization_design_id FK "NULL, SET NULL"
        UUID source_custom_template_id FK "NULL, SET NULL"
        UUID attached_by FK "NULL, SET NULL"
        TIMESTAMPTZ attached_at
        TIMESTAMPTZ updated_at
    }

    mail_worker_heartbeats {
        TEXT worker_id PK
        TIMESTAMPTZ last_seen_at
        JSONB metadata
    }
```

**Ràng buộc và index đáng chú ý**

| Bảng | Ràng buộc / index | Lý do |
|------|-------------------|-------|
| `email_deliveries` | `idempotency_key UNIQUE` | Chống gửi trùng; khoá băm từ payload bất biến (không phải `invite_id`) nên sửa nội dung template vẫn gửi lại được |
| `email_deliveries` | `UNIQUE (provider, provider_message_id)` WHERE NOT NULL | Ánh xạ webhook Resend về bản ghi |
| `mail_outbox` | `delivery_id UNIQUE` + partial index `(status, available_at, created_at)` WHERE `status IN ('PENDING','FAILED')` | Relay `MailOutboxRelay` quét theo trạng thái chờ |
| `email_webhook_events` | `UNIQUE (provider, provider_event_id)` | Chống webhook trùng lặp |
| `mail_design_versions` | `(design_id, version_number)` UNIQUE | Mỗi design có chuỗi version tuyến tính |
| `system_mail_templates` | `(name, language)` UNIQUE | Mỗi ngôn ngữ có đúng 1 bản đã phát hành |
| `campaign_mails` | `PRIMARY KEY (campaign_id)` | Một campaign có tối đa 1 cấu hình mail (gắn liền theo 1:1) |
| `mail_custom_templates` | `idx_mail_custom_templates_scope (organization_id, updated_at DESC)` | Truy vấn template tùy chỉnh theo tổ chức |

**Thiết kế snapshot** — `content_snapshot` ở `system_mail_templates`,
`mail_custom_templates`, `campaign_mails` đều là `JSONB` bất biến `{subject, body,
language}`. Khi HR gắn mail vào campaign, `design_html_snapshot` cũng được sao chép nguyên bản.
Nguyên tắc này bảo đảm: (a) email đã xếp hàng không bị thay đổi khi admin sửa design gốc;
(b) replay kiểm chứng độc lập với trạng thái hiện tại; (c) audit có thể tái dựng chính
xác nội dung đã gửi.

**Máy trạng thái gửi** — `QUEUED → PROCESSING → SENT → DELIVERED`, với các nhánh lỗi
`BOUNCED`, `COMPLAINED`, `RETRY_WAIT`, `FAILED`. Webhook Resend cập nhật `DELIVERED`,
`BOUNCED`, `COMPLAINED`. `RETRY_WAIT` dùng khi provider trả 429/5xx.

**Heartbeat worker** — `mail_worker_heartbeats` cho phép admin giám sát mail worker đang
sống. Worker ghi `worker_id` (hostname + PID) với `last_seen_at` mỗi 30 giây; dashboard
coi worker là "chết" nếu không thấy trong 90 giây.

## 6.12. Trình tự migration

| Tệp | Nội dung chính |
|-----|----------------|
| `00-temporal-db.sql` | Chuẩn bị database cho Temporal |
| `01-schema.sql` | Tạo user `temporal`; 11 bảng nền tảng: `users`, `profiles`, `cv_documents`, `job_descriptions`, `interview_sessions`, `interview_qa`, `rate_limit_config`, `outbox_events`, `processed_events`, `cv_analysis_results`, `job_roles` (refresh token nằm ở Redis, không tạo bảng) |
| `02-jd-match-schema.sql` | `cv_structured_data`, `cv_jd_match_results` |
| `03-hr-campaign-schema.sql` | **Bước chuyển hướng lớn nhất** — **giữ** `rate_limit_config`; tạo 12 bảng HR/campaign; `ALTER` thêm cột đa chủ thể (`organization_id`, `candidate_id`) vào `cv_documents`; thêm `campaign_id`, `candidate_id`, `invite_id` vào `interview_sessions`; thêm 5 cột HR vào `interview_qa`; tạo `audit_logs` |
| `04-hr-onboarding-bulk.sql` | `email_domain` cho tổ chức; kho câu hỏi phạm vi hệ thống (`scope`, `category`, `difficulty`, bỏ `NOT NULL` của `organization_id`); mở rộng `source` thêm `system`; unique index thứ tự câu hỏi; hai bảng nhập CV theo lô |
| `05-cv-import-file-id.sql` | `cv_import_items.file_id` + index |
| `06-interview-proctoring-evaluation.sql` | 6 cột vòng đời cho `interview_sessions`; unique index `interview_qa`; 7 bảng proctoring/chấm điểm |
| `07-system-template-owner.sql` | Bật `pgcrypto`; tạo user placeholder không role, mật khẩu ngẫu nhiên, làm chủ template hệ thống. (Tài khoản HR/Admin mẫu nay ở `docker/seed/10-seed-accounts.sql`, chỉ chạy khi `SEED_DEMO_DATA=true`) |
| `08-invite-question-snapshot.sql` | `invites.questions_snapshot` |
| `09-integrity-reports.sql` | `integrity_reports` + index theo `integrity_tag` |
| `10-hr-review-rich-media.sql` | `interview_sentence_chapters`, `interview_pip_media` |
| `11-drop-refresh-tokens.sql` | `DROP TABLE IF EXISTS refresh_tokens` (chuyển sang Redis) |
| `12-interview-media-tts.sql` | Thêm `tts` vào CHECK `media_type` của `interview_media` và `media_upload_reservations` |
| `13-question-bank-recommend-indexes.sql` | Hoàn thiện cột/CHECK/index cho `question_bank_items`; **tạo lại** `rate_limit_config` nếu thiếu; index `invites(campaign_id, candidate_id)` |
| `14-skill-graph.sql` | `skills`, `skill_synonyms`, `skill_relations` |
| `15-coverage-eval.sql` | `interview_qa.expected_concepts`, `interview_sessions.coverage_json` |
| `16-admin-settings.sql` | `platform_settings` + seed tham số TTS (VieNeu) và STT (Whisper/Silero) |
| `17-interview-workflow-recovery.sql` | Partial index cho `interview_sessions` trạng thái `starting` (đối soát Temporal) |
| `18-admin-runtime-settings.sql` | Seed thêm các tham số audio runtime vào `platform_settings` |
| `19-answer-submission-outbox.sql` | `interview_answer_submissions` (relay câu trả lời bền vững) |
| `20-answer-submission-relay-lease.sql` | Thêm cột lease + trạng thái `retry_wait`/`delivering` cho relay |
| `21-stream-settings.sql` | Seed cấu hình luồng audio vào `platform_settings`: Whisper model/device (`large-v3-turbo-q5_0`), CPU threads, flow buffer (`max_buffer_bytes`, watermarks), lexicon |
| `22-answer-submission-turn-id.sql` | Thêm cột `turn_id` vào `interview_answer_submissions` và index `idx_answer_submissions_session_turn` |
| `22-rich-media-recovery.sql` | Tạo bảng `rich_media_jobs` (hàng đợi phục hồi PiP/chapters) và unique index `interview_media(session_id, minio_path)` |
| `23-tts-expressiveness.sql` | Nâng cấu hình `tts.vieneu.temperature` từ 0.75 lên 0.82 cho ngữ điệu tự nhiên |
| `24-event-dead-letters.sql` | Tạo bảng `event_dead_letters` (Dead Letter Queue lưu sự kiện outbox/inbox hỏng) |
| `25-outbox-next-attempt.sql` | Thêm cột `next_attempt_at` và index `idx_outbox_events_status_next_attempt` cho `outbox_events` |
| `26-mail-delivery.sql` | `email_deliveries`, `mail_outbox`, `email_webhook_events` — máy trạng thái gửi mail, outbox vận chuyển, nhật ký webhook |
| `27-mail-worker-heartbeat.sql` | `mail_worker_heartbeats` — giám sát mail worker |
| `28-mail-authoring.sql` | `mail_designs`, `mail_design_versions`, `system_mail_templates`, `organization_mail_designs`, `mail_custom_templates`, `campaign_mails`; thêm `html_body` vào `email_deliveries`; seed 4 template hệ thống |
| `34-mail-template-body-fixes.sql` | Sửa nội dung template mail hệ thống (tách ra từ dữ liệu demo cũ). Dữ liệu demo nay ở `docker/seed/20-development-demo-data.sql`, chỉ chạy khi `SEED_DEMO_DATA=true` |
| `30-rename-system-mail-templates.sql` | Đổi tên template hệ thống sang tên tiếng Anh theo chủ đề, đồng nhất giữa các ngôn ngữ |
| `31-update-tts-first-chunk-cadence.sql` | Cập nhật `tts.vieneu.first_chunk_seconds` thành 0.80s loại bỏ hiện tượng giật âm thanh ở gói phát đầu |

**Đặc điểm migration** — Từ tệp `02` trở đi, mọi câu lệnh dùng `CREATE TABLE IF NOT EXISTS`,
`ADD COLUMN IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS` —
tức là **idempotent**, an toàn khi chạy lại.

**Cảnh báo vận hành** — Vì `docker/init-db` được PostgreSQL chỉ chạy **một lần khi volume
rỗng**, môi trường đã có volume trước khi thêm migration mới sẽ **không** tự nhận bảng mới.
Đây là lý do `integrity-worker` và `rich-media-worker` tự bảo đảm schema khi khởi động
(`_ensure_integrity_schema`, `_ensure_schema`). Ngoài hai worker này, không có công cụ
migration runtime nào khác trong repository.

## 6.13. Lưu trữ đối tượng trên MinIO

Bucket duy nhất: **`interview-platform`**, chế độ `anonymous set none` (bắt buộc presigned URL).

| Loại dữ liệu | Mẫu đường dẫn | Ghi bởi | Hằng số / hạn presigned |
|--------------|---------------|---------|-------------------------|
| Audio câu trả lời (đã ghép) | `users/{user_id}/audio/{session_id}/{question_id}.wav` | AI Service `AudioAssemblerService` (`AUDIO_PATH_TEMPLATE`) | — |
| Media upload đơn | `sessions/{sessionId}/q{question_index}/{media_type}-{uuid}.webm` | Gateway `MediaService.requestUploadUrl` | 900 giây |
| Media theo chunk | `sessions/{sessionId}/{media_type}/q{question_index}/chunk-{chunk_index}-{uuid}.webm` | Gateway `MediaService.reserveChunk` | 900 giây |
| Video PiP đã ghép | `sessions/{sessionId}/pip/interview-pip.mp4` | `rich-media-worker` | 900 giây (khi đọc) |
| Báo cáo PDF | `interview-reports/{sessionId}/report.pdf` | Gateway `ReportService` | 900 giây |
| Tệp CV | Do `FileService` / `CvService` sinh | Gateway | — |
| Clip TTS (phục vụ ghép PiP offline) | Ghi bởi `audit/tts_persist.py` (kèm bản ghi `interview_media` với `media_type = 'tts'`) | AI Service `GenerateTTS` (best-effort, ngoài luồng gRPC) | — |

Định dạng đường dẫn lưu trong DB là `s3://interview-platform/{objectKey}`. Mọi nơi đọc
đều kiểm tra tiền tố này trước khi cắt lấy `objectKey` — ví dụ `MediaService.verifyChunk`
trả `400` "Invalid minio path" nếu tiền tố không khớp.

## 6.14. Lưu trữ trên Redis

| Mục đích | Cơ chế | Nơi cài đặt |
|----------|--------|-------------|
| **Lưu refresh token** | Khoá `refresh_token:{sha256(token)}` → `userId`, TTL = `JWT_REFRESH_EXPIRY_DAYS` × 86400 giây. Đổi token bằng `GETDEL` (nguyên tử, dùng một lần) | `auth/refresh-token.store.ts` |
| Phát tán Socket.IO liên pod | `@socket.io/redis-adapter`, kết nối `REDIS_URL` (compose: `redis://:${REDIS_PASSWORD}@redis:6379`) | `realtime/redis-io.adapter.ts` |
| Hàng đợi job | BullMQ | `bullmq/` |
| Giới hạn tần suất | Cửa sổ trượt trên Redis (xem ghi chú ở tài liệu 14 về việc guard chưa được gắn) | `rate-limit/rate-limit.service.ts` |
| Client Redis dùng chung | Provider `REDIS_CLIENT` trên `ioredis` | `common/redis/redis.provider.ts` |

Vì refresh token nằm ở Redis, **mất dữ liệu Redis đồng nghĩa mọi phiên đăng nhập bị đăng
xuất** (access token vẫn hiệu lực tới khi hết hạn 900 giây, nhưng không làm mới được).
