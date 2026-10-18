# 04. Sơ đồ Use Case

> *Chương này mô tả hệ thống use case của TalentLens theo mô hình UML, xuất phát từ
> câu hỏi "ai được phép làm gì trên hệ thống". Ranh giới chức năng được rút trực tiếp
> từ các decorator `@Roles`, `@Public`, và các guard trong mã nguồn `api-gateway`,
> không suy diễn từ tài liệu thiết kế. Khi một hành vi chỉ xuất hiện trong comment
> hoặc chưa được cài đặt, tài liệu ghi rõ thay vì giả định.*
>
> *Ở đợt cập nhật hiện tại, hệ thống bổ sung hai phân hệ lớn so với phiên bản trước:
> (i) phân hệ **mail** với ba miền chức năng (delivery, authoring, AI assistance), và
> (ii) kênh realtime thứ hai `hr-events` dành riêng cho dashboard nhà tuyển dụng.
> Đồng thời, tên miền route UI đã được đổi (`/campaigns` → `/jobs`, bổ sung `/mail`,
> `/invitations`, `/interviews`, `/reports`, `/settings`, `/admin/mail-designs`,
> `/dashboard`) nhưng tầng API và cơ sở dữ liệu giữ nguyên danh từ `campaigns`,
> `invites`, `interviews`. Sự tách biệt này là một quyết định thiết kế có chủ đích và
> được phản ánh xuyên suốt chương.*

## 4.1. Danh sách actor

| Actor | Loại | Mô tả | Cách nhận diện trong hệ thống |
|-------|------|-------|-------------------------------|
| **Candidate** | Chính | Ứng viên tham gia phỏng vấn | JWT có `roles` chứa `candidate` |
| **Recruiter (HR)** | Chính | Nhân sự quản lý tuyển dụng | JWT có `roles` chứa `recruiter`, đồng thời là bản ghi trong `organization_members` |
| **Organization Owner** | Chính | Chuyên biệt hoá của Recruiter, người tạo tổ chức | `organization_members.role = 'owner'` |
| **System Admin** | Chính | Quản trị hệ thống | JWT có `roles` chứa `admin` |
| **LLM Provider** | Phụ (hệ thống ngoài) | OpenAI hoặc Groq | Gọi HTTPS từ AI Service |
| **Resend** | Phụ (hệ thống ngoài) | Nhà cung cấp gửi email transactional | HTTPS từ `MailDeliveryWorker`, webhook HMAC ngược lại `/mail/webhooks/resend` |
| **Temporal Server** | Phụ (hệ thống ngoài) | Máy chủ điều phối workflow | gRPC từ Workflow Service |
| **Scheduler** | Phụ (thời gian) | Kích hoạt tác vụ định kỳ | `RetentionService` (chu kỳ 24h), `OutboxRelayWorker` (chu kỳ 2s), `MailOutboxRelay` (chu kỳ 1s), `MailDeliveryWorker.recordHeartbeat` (chu kỳ 10s) |

Quan hệ tổng quát hoá: `Organization Owner` là một dạng đặc biệt của `Recruiter`;
`System Admin` có `ROLE_HIERARCHY` bao trùm `Recruiter` và `Candidate` (nhưng lưu ý
mã nguồn hiện dùng kiểm tra vai trò phẳng).

## 4.2. Sơ đồ Use Case tổng quát

```mermaid
flowchart LR
    CAND(["Candidate"])
    HR(["Recruiter / HR"])
    OWNER(["Organization Owner"])
    ADMIN(["System Admin"])
    SCHED(["Scheduler"])
    LLM(["LLM Provider"])
    TMP(["Temporal Server"])
    RESEND(["Resend"])

    subgraph SYSTEM["AI Interview Platform"]
        direction TB

        subgraph UC_AUTH["A. Xác thực và hồ sơ"]
            A1(["UC-A1 Đăng ký tài khoản"])
            A2(["UC-A2 Đăng nhập"])
            A3(["UC-A3 Làm mới token / Đăng xuất"])
            A4(["UC-A4 Quản lý hồ sơ cá nhân"])
        end

        subgraph UC_ORG["B. Tổ chức"]
            B1(["UC-B1 Tạo tổ chức"])
            B2(["UC-B2 Xem tổ chức của tôi"])
            B3(["UC-B3 Mời thành viên vào tổ chức"])
        end

        subgraph UC_JD["C. Mô tả công việc và CV"]
            C1(["UC-C1 Tạo mô tả công việc"])
            C2(["UC-C2 Tải CV lên"])
            C3(["UC-C3 Phân tích CV"])
            C4(["UC-C4 Đối sánh CV với JD"])
            C5(["UC-C5 Xem kết quả phân tích CV"])
        end

        subgraph UC_CAMP["D. Chiến dịch tuyển dụng"]
            D1(["UC-D1 Tạo chiến dịch"])
            D2(["UC-D2 Soạn bộ câu hỏi phỏng vấn"])
            D3(["UC-D3 Nhận gợi ý câu hỏi theo JD"])
            D4(["UC-D4 Thêm ứng viên vào chiến dịch"])
            D5(["UC-D5 Nhập CV theo lô"])
            D6(["UC-D6 Phát hành chiến dịch"])
            D7(["UC-D7 Cập nhật / xoá chiến dịch"])
        end

        subgraph UC_INV["E. Thư mời"]
            E1(["UC-E1 Phát hành thư mời"])
            E2(["UC-E2 Xác thực thư mời"])
            E3(["UC-E3 Nhận thư mời và tạo buổi phỏng vấn"])
            E4(["UC-E4 Thu hồi thư mời"])
        end

        subgraph UC_MAIL["M. Email giao dịch"]
            M1(["UC-M1 Soạn email mời"])
            M2(["UC-M2 Gửi / gửi lại email mời"])
            M3(["UC-M3 Quản lý kho thiết kế<br/>(admin)"])
            M4(["UC-M4 Quản lý mẫu riêng<br/>của tổ chức"])
            M5(["UC-M5 Gắn email vào chiến dịch"])
            M6(["UC-M6 AI hỗ trợ soạn nội dung"])
            M7(["UC-M7 AI sinh thiết kế email"])
            M8(["UC-M8 Giám sát hàng đợi<br/>(admin)"])
            M9(["UC-M9 Theo dõi trạng thái gửi"])
        end

        subgraph UC_DASH["N. Dashboard HR realtime"]
            N1(["UC-N1 Theo dõi tiến độ<br/>phân tích CV / đối sánh JD"])
            N2(["UC-N2 Theo dõi thay đổi chiến dịch"])
            N3(["UC-N3 Theo dõi thay đổi<br/>ứng viên / thư mời mới"])
        end

        subgraph UC_ITV["F. Buổi phỏng vấn"]
            F1(["UC-F1 Ghi nhận đồng ý thu thập dữ liệu"])
            F2(["UC-F2 Bắt đầu buổi phỏng vấn"])
            F3(["UC-F3 Phỏng vấn thoại hai chiều"])
            F4(["UC-F4 Nộp câu trả lời"])
            F5(["UC-F5 Tải media buổi phỏng vấn"])
            F6(["UC-F6 Giám sát vi phạm (proctoring)"])
            F7(["UC-F7 Tiếp tục sau khi tạm dừng"])
            F8(["UC-F8 Kết thúc buổi phỏng vấn"])
        end

        subgraph UC_EVAL["G. Chấm điểm và báo cáo"]
            G1(["UC-G1 Chấm điểm theo lô"])
            G2(["UC-G2 Tạo tóm tắt buổi phỏng vấn"])
            G3(["UC-G3 Kiểm tra liêm chính"])
            G4(["UC-G4 Tạo chương chép lời và video PiP"])
            G5(["UC-G5 Xem lại buổi phỏng vấn"])
            G6(["UC-G6 Xuất báo cáo"])
            G7(["UC-G7 Xem lịch sử phỏng vấn"])
        end

        subgraph UC_ADM["H. Quản trị"]
            H1(["UC-H1 Quản lý kho câu hỏi"])
            H2(["UC-H2 Xem analytics"])
            H3(["UC-H3 Xoá media hết hạn"])
            H4(["UC-H4 Cấu hình TTS/STT<br/>(Admin Settings)"])
        end
    end

    CAND --- A1
    CAND --- A2
    CAND --- A3
    CAND --- A4
    CAND --- B2
    CAND --- C2
    CAND --- C3
    CAND --- C5
    CAND --- E2
    CAND --- E3
    CAND --- F1
    CAND --- F2
    CAND --- F3
    CAND --- F4
    CAND --- F5
    CAND --- F6
    CAND --- F7
    CAND --- F8
    CAND --- G7

    HR --- A2
    HR --- B2
    HR --- B3
    HR --- C1
    HR --- C4
    HR --- C5
    HR --- D1
    HR --- D2
    HR --- D3
    HR --- D4
    HR --- D5
    HR --- D6
    HR --- D7
    HR --- E1
    HR --- E4
    HR --- M1
    HR --- M2
    HR --- M4
    HR --- M5
    HR --- M6
    HR --- M7
    HR --- M9
    HR --- N1
    HR --- N2
    HR --- N3
    HR --- G5
    HR --- G6

    OWNER --- B1
    OWNER --- B3
    OWNER -.->|"là một"| HR

    ADMIN --- H1
    ADMIN --- H2
    ADMIN --- H4
    ADMIN --- M3
    ADMIN --- M8
    ADMIN --- G5
    ADMIN --- G6

    SCHED --- H3
    SCHED --- G1
    SCHED --- M2

    C3 -.->|"«include»"| LLM
    C4 -.->|"«include»"| LLM
    D3 -.->|"«include»"| LLM
    F3 -.->|"«include»"| LLM
    G1 -.->|"«include»"| LLM
    G2 -.->|"«include»"| LLM
    M6 -.->|"«include»"| LLM
    M7 -.->|"«include»"| LLM
    M2 -.->|"«include»"| RESEND
    F2 -.->|"«include»"| TMP
    F3 -.->|"«include»"| TMP
```

## 4.3. Quan hệ include / extend

```mermaid
flowchart TB
    E3(["UC-E3 Nhận thư mời"])
    E2(["UC-E2 Xác thực thư mời"])
    F2(["UC-F2 Bắt đầu buổi phỏng vấn"])
    F1(["UC-F1 Đồng ý thu thập dữ liệu"])
    F3(["UC-F3 Phỏng vấn thoại hai chiều"])
    F3A(["Sinh câu hỏi"])
    F3B(["Chuyển giọng nói thành văn bản"])
    F3C(["Điều hướng lượt hội thoại"])
    F3D(["Tổng hợp giọng nói"])
    F4(["UC-F4 Nộp câu trả lời"])
    F6(["UC-F6 Giám sát vi phạm"])
    F7(["UC-F7 Tiếp tục sau tạm dừng"])
    FF(["Kết thúc do vượt số lần vi phạm<br/>(forfeited)"])
    F8(["UC-F8 Kết thúc buổi phỏng vấn"])
    F5(["UC-F5 Tải media"])
    G1(["UC-G1 Chấm điểm theo lô"])
    G2(["UC-G2 Tạo tóm tắt"])
    G3(["UC-G3 Kiểm tra liêm chính"])
    G4(["UC-G4 Chương chép lời + PiP"])
    G5(["UC-G5 Xem lại buổi phỏng vấn"])
    G6(["UC-G6 Xuất báo cáo"])
    D2(["UC-D2 Soạn bộ câu hỏi"])
    D3(["UC-D3 Gợi ý câu hỏi theo JD"])
    E1(["UC-E1 Phát hành thư mời"])
    C2(["UC-C2 Tải CV lên"])
    C3(["UC-C3 Phân tích CV"])

    E3 -->|"«include»"| E2
    F2 -->|"«include»"| F1
    F3 -->|"«include»"| F3A
    F3 -->|"«include»"| F3B
    F3 -->|"«include»"| F3C
    F3 -->|"«include»"| F3D
    F3 -->|"«include»"| F4
    F7 -.->|"«extend»"| F6
    FF -.->|"«extend»"| F6
    F8 -->|"«include»"| F5
    F8 -->|"«include»"| G1
    G1 -->|"«include»"| G2
    G3 -.->|"«extend»"| G2
    G4 -.->|"«extend»"| G2
    G5 -->|"«include»"| G3
    G5 -->|"«include»"| G4
    G6 -.->|"«extend»"| G5
    D3 -.->|"«extend»"| D2
    E1 -->|"«include»"| D2
    C3 -.->|"«extend»"| C2
```

Ghi chú về `«include»` giữa `UC-E1` và `UC-D2`: `InvitesService.generate` ném lỗi
`BadRequestException` nếu campaign chưa có câu hỏi nào, nên soạn câu hỏi là điều kiện
bắt buộc để phát hành thư mời.

## 4.4. Sơ đồ Use Case theo từng nhóm actor

### 4.4.1. Ứng viên

```mermaid
flowchart LR
    CAND(["Candidate"])

    subgraph S["Phạm vi ứng viên"]
        U1(["Đăng ký / Đăng nhập"])
        U2(["Cập nhật hồ sơ"])
        U3(["Tải CV lên và xem phân tích"])
        U4(["Mở link mời /i/:token"])
        U5(["Xác thực và nhận thư mời"])
        U6(["Đồng ý quyền micro / camera / màn hình / LLM"])
        U7(["Kiểm tra thiết bị và vào phòng"])
        U8(["Trả lời bằng giọng nói"])
        U9(["Xem phụ đề trực tiếp"])
        U10(["Nghe câu hỏi bằng TTS"])
        U11(["Báo im lặng (no_answer)"])
        U12(["Xử lý tạm dừng do vi phạm"])
        U13(["Tiếp tục từ checkpoint"])
        U14(["Kết thúc buổi phỏng vấn"])
        U15(["Xem lịch sử và chi tiết buổi phỏng vấn"])
    end

    CAND --- U1
    CAND --- U2
    CAND --- U3
    CAND --- U4
    CAND --- U5
    CAND --- U6
    CAND --- U7
    CAND --- U8
    CAND --- U9
    CAND --- U10
    CAND --- U11
    CAND --- U12
    CAND --- U13
    CAND --- U14
    CAND --- U15
```

Lưu ý quyền: khi ứng viên xem chi tiết session của chính mình
(`GET /history/:sessionId`), trường `feedback` của mỗi câu bị lọc bỏ hai namespace
`proctor_signals` và `integrity` (hàm `scrubCandidateFeedback`). Ứng viên **không**
xem hay xuất được báo cáo HR (`ReportAccessService` chỉ cho thành viên tổ chức).

### 4.4.2. HR / Recruiter

```mermaid
flowchart LR
    HR(["Recruiter / HR"])

    subgraph S["Phạm vi HR"]
        subgraph SETUP["Thiết lập"]
            V1(["Tạo tổ chức (khi đăng ký account_type=hr)"])
            V2(["Mời thành viên tổ chức"])
            V3(["Tạo mô tả công việc"])
        end
        subgraph CAMPAIGN["Chiến dịch (UI: /jobs)"]
            V4(["Tạo chiến dịch (rời hoặc kèm JD)"])
            V5(["Xem danh sách / chi tiết chiến dịch"])
            V6(["Nhận gợi ý câu hỏi theo JD"])
            V7(["Thay thế toàn bộ bộ câu hỏi"])
            V8(["Thêm / xoá ứng viên"])
            V9(["Gắn / xoá CV của ứng viên"])
            V10(["Nhập CV theo lô: tạo batch, xin URL, xác nhận, sửa nháp, chốt"])
            V11(["Phát hành chiến dịch"])
            V12(["Cập nhật / xoá chiến dịch"])
        end
        subgraph INVITE["Thư mời (UI: /invitations)"]
            V13(["Phát hành thư mời (đóng băng câu hỏi)"])
            V14(["Thu hồi thư mời"])
        end
        subgraph MAIL["Email (UI: /mail)"]
            V21(["Soạn email mời cho chiến dịch"])
            V22(["Gọi AI sinh / cải tiến nội dung"])
            V23(["Gọi AI sinh thiết kế riêng cho tổ chức"])
            V24(["Quản lý mẫu tuỳ biến (custom templates)"])
            V25(["Theo dõi trạng thái gửi, gửi lại email lỗi"])
        end
        subgraph DASH["Dashboard realtime (UI: /dashboard)"]
            V26(["Nhận tiến độ phân tích CV / đối sánh JD"])
            V27(["Nhận thay đổi trạng thái chiến dịch"])
            V28(["Nhận thay đổi ứng viên / thư mời mới"])
        end
        subgraph REVIEW["Đánh giá (UI: /interviews, /reports)"]
            V15(["Xem media, tín hiệu, sự kiện kỹ thuật"])
            V16(["Xem thẻ điểm liêm chính"])
            V17(["Xem chương chép lời và video PiP"])
            V18(["Xem điểm và phản hồi từng câu"])
            V19(["Xuất báo cáo"])
            V20(["Đối sánh CV với JD"])
        end
    end

    HR --- V1
    HR --- V2
    HR --- V3
    HR --- V4
    HR --- V5
    HR --- V6
    HR --- V7
    HR --- V8
    HR --- V9
    HR --- V10
    HR --- V11
    HR --- V12
    HR --- V13
    HR --- V14
    HR --- V15
    HR --- V16
    HR --- V17
    HR --- V18
    HR --- V19
    HR --- V20
    HR --- V21
    HR --- V22
    HR --- V23
    HR --- V24
    HR --- V25
    HR --- V26
    HR --- V27
    HR --- V28
```

### 4.4.3. System Admin

```mermaid
flowchart LR
    ADMIN(["System Admin"])

    subgraph S["Phạm vi Admin"]
        W1(["Tạo câu hỏi kho (scope system hoặc organization)"])
        W2(["Liệt kê / tìm câu hỏi kho"])
        W3(["Xem chi tiết câu hỏi kho"])
        W4(["Cập nhật câu hỏi kho"])
        W5(["Xoá câu hỏi kho"])
        W6(["Xem analytics tổng hợp theo khoảng thời gian"])
        W7(["Xem media buổi phỏng vấn"])
        W8(["Xuất báo cáo"])
        W9(["Chỉnh tham số TTS/STT (Admin Settings)"])
        W10(["Phát hành mail design hệ thống (mail_designs / mail_design_versions)"])
        W11(["Giám sát hàng đợi mail (pause / resume / retry-failed)"])
    end

    ADMIN --- W1
    ADMIN --- W2
    ADMIN --- W3
    ADMIN --- W4
    ADMIN --- W5
    ADMIN --- W6
    ADMIN --- W7
    ADMIN --- W8
    ADMIN --- W9
    ADMIN --- W10
    ADMIN --- W11
```

Toàn bộ `QuestionBankController` được bảo vệ bởi `@Roles(Role.Admin)` ở cấp class,
nên HR thường **không** truy cập được kho câu hỏi qua API này; HR chỉ đọc gợi ý
thông qua `GET /campaigns/:campaignId/questions/recommendations`.

`GET /analytics` cũng chỉ dành cho `Role.Admin`. Tương tự, các endpoint
`GET /mail/admin/designs`, `POST /mail/admin/designs`, `POST /mail/admin/designs/:id/versions`,
`PATCH /mail/admin/design-versions/:id`, `POST /mail/admin/design-versions/:id/release`,
`GET /mail/monitor` và `POST /mail/monitor/:action` đều gắn `@Roles(Role.Admin)`.

### 4.4.4. Tác nhân hệ thống (không do người dùng kích hoạt)

```mermaid
flowchart LR
    SCHED(["Scheduler / Worker"])
    KAFKA(["Sự kiện Kafka"])

    subgraph S["Tác vụ nền"]
        X1(["Đẩy outbox sang Kafka<br/>chu kỳ 2s, lô 20"])
        X2(["Xoá interview_media quá MEDIA_RETENTION_DAYS<br/>chu kỳ 24h"])
        X3(["Trích xuất văn bản CV → cv.processed"])
        X4(["Phân tích CV → cv.analysis.completed"])
        X5(["Đối sánh CV–JD → cv.jd_match.completed"])
        X6(["Phân tích JD → job_description.analyzed"])
        X7(["Ghép audio câu trả lời → audio.assembled"])
        X8(["Chấm điểm theo lô + tóm tắt → session.completed"])
        X9(["Audit liêm chính → integrity_reports"])
        X10(["Chương chép lời + PiP → interview_sentence_chapters, interview_pip_media"])
        X11(["Cập nhật read model CV/JD/profile"])
        X12(["MailOutboxRelay: quét mail_outbox<br/>chu kỳ 1s, lô 50"])
        X13(["MailDeliveryWorker: gửi qua Resend<br/>concurrency MAIL_WORKER_CONCURRENCY"])
        X14(["MailDeliveryWorker.recordHeartbeat<br/>chu kỳ 10s → mail_worker_heartbeats"])
    end

    SCHED --- X1
    SCHED --- X2
    SCHED --- X12
    SCHED --- X13
    SCHED --- X14
    KAFKA --- X3
    KAFKA --- X4
    KAFKA --- X5
    KAFKA --- X6
    KAFKA --- X7
    KAFKA --- X8
    KAFKA --- X9
    KAFKA --- X10
    KAFKA --- X11
```

## 4.5. Bảng tra use case → endpoint / cơ chế

| Mã | Use case | Cơ chế kích hoạt |
|----|----------|------------------|
| UC-A1 | Đăng ký tài khoản | `POST /auth/register` |
| UC-A2 | Đăng nhập | `POST /auth/login`; phục hồi phiên bằng `GET /auth/me` |
| UC-A3 | Làm mới token / Đăng xuất | `POST /auth/refresh`, `POST /auth/logout` (đọc cookie `refresh_token`, không có body) |
| UC-A4 | Quản lý hồ sơ | `POST /users/profile`, `GET /users/profile`, `PATCH /users/profile` |
| UC-B1 | Tạo tổ chức | `POST /organizations` hoặc tự động khi `POST /auth/register` với `account_type=hr` |
| UC-B2 | Xem tổ chức của tôi | `GET /organizations` |
| UC-B3 | Mời thành viên | `POST /organizations/:orgId/members` |
| UC-C1 | Tạo JD | `POST /job-descriptions` |
| UC-C2 | Tải CV lên | `POST /cv/upload-url` → PUT presigned → `POST /cv/confirm-upload` |
| UC-C3 | Phân tích CV | Tự động qua `cv.uploaded` → `cv.processed`, hoặc chủ động `POST /cv/:fileId/analyze` |
| UC-C4 | Đối sánh CV–JD | `POST /cv/:fileId/match/by-jd` |
| UC-C5 | Xem kết quả phân tích | `GET /cv/:fileId/analysis`, `GET /cv/:fileId/analysis/stream` (SSE), `GET /cv/:fileId/match` |
| UC-D1 | Tạo chiến dịch | `POST /campaigns` hoặc `POST /campaigns/with-jd` |
| UC-D2 | Soạn bộ câu hỏi | `PUT /campaigns/:campaignId/questions` |
| UC-D3 | Gợi ý câu hỏi | `GET /campaigns/:campaignId/questions/recommendations` |
| UC-D4 | Thêm ứng viên | `POST /campaigns/:campaignId/candidates` |
| UC-D5 | Nhập CV theo lô | Nhóm endpoint `/campaigns/:campaignId/cv-import/*` |
| UC-D6 | Phát hành chiến dịch | `POST /campaigns/:campaignId/publish` |
| UC-D7 | Cập nhật / xoá | `PATCH /campaigns/:campaignId`, `DELETE /campaigns/:campaignId` |
| UC-E1 | Phát hành thư mời | `POST /invites` |
| UC-E2 | Xác thực thư mời | `GET /invites/verify/:token` (public) |
| UC-E3 | Nhận thư mời | `POST /invites/:token/claim` |
| UC-E4 | Thu hồi thư mời | `POST /invites/:token/revoke` |
| UC-M1 | Soạn email mời | `POST /mail/campaigns/:campaignId/mail`, `GET /mail/campaigns/:campaignId/mail` |
| UC-M2 | Gửi / gửi lại email | `POST /invites/:token/send-email` (qua `MailService.sendInvitationEmail`), `POST /mail/:id/resend` |
| UC-M3 | Quản lý kho thiết kế (admin) | `GET /mail/admin/designs`, `POST /mail/admin/designs`, `POST /mail/admin/designs/:id/versions`, `PATCH /mail/admin/design-versions/:id`, `POST /mail/admin/design-versions/:id/release` |
| UC-M4 | Quản lý mẫu riêng tổ chức | `GET /mail/library`, `GET /mail/custom-templates`, `POST /mail/custom-templates`, `PATCH /mail/custom-templates/:id` |
| UC-M5 | Gắn email vào chiến dịch | `POST /mail/campaigns/:campaignId/mail` với `AttachCampaignMailDto` |
| UC-M6 | AI hỗ trợ soạn nội dung | `POST /mail/ai/content-v2` |
| UC-M7 | AI sinh thiết kế | `POST /mail/ai/design` |
| UC-M8 | Giám sát hàng đợi (admin) | `GET /mail/monitor`, `POST /mail/monitor/:action` (`pause` / `resume` / `retry-failed`) |
| UC-M9 | Theo dõi trạng thái gửi | `GET /mail`, `GET /mail/:id` |
| UC-N1 | Tiến độ phân tích CV | WebSocket `/events`: `cv.analysis.progress` |
| UC-N2 | Theo dõi thay đổi chiến dịch / ứng viên | WebSocket `/events`: `campaign.updated`, `candidate.updated`, `invite.created` |
| UC-N3 | Đăng ký theo phòng | WebSocket `/events`: `subscribe.campaign`, `subscribe.candidate` |
| UC-F1 | Đồng ý thu thập dữ liệu | `POST /consents`, `GET /consents/sessions/:sessionId` |
| UC-F2 | Bắt đầu buổi phỏng vấn | `POST /interviews/sessions/:sessionId/start` |
| UC-F3 | Phỏng vấn thoại | WebSocket `/interview`: `session:join`, `session:joined`, `session:ready`, `audio:chunk` |
| UC-F4 | Nộp câu trả lời | `POST /interviews/answers` (ghi bền vững + relay theo `submission_id`), `GET /interviews/sessions/:sessionId/submissions/:submissionId` (phục hồi), hoặc WS `session:no_answer` |
| UC-F5 | Tải media | `/media/sessions/:sessionId/*` |
| UC-F6 | Giám sát vi phạm | `POST /interviews/sessions/:sessionId/interrupt` |
| UC-F7 | Tiếp tục | `POST /interviews/sessions/:sessionId/resume` |
| UC-F8 | Kết thúc | `POST /interviews/sessions/:sessionId/end`, `POST /interviews/sessions/:sessionId/awaiting-media` |
| UC-G1 | Chấm điểm theo lô | Pha `PhaseEvaluation`: activity `EvaluateSession` (chấm tổng thể "Evidence Hunter") — dự phòng `EvaluateAnswer` từng câu |
| UC-G2 | Tạo tóm tắt | Đường chính: nằm trong kết quả `EvaluateSession`; dự phòng: pha `PhaseSummary` → activity `GenerateSessionSummary`; kết thúc phát `session.completed` |
| UC-G3 | Kiểm tra liêm chính | `integrity-worker` tiêu thụ `session.completed` |
| UC-G4 | Chương chép lời + PiP | `rich-media-worker` tiêu thụ `session.completed` / `session.media_ready` |
| UC-G5 | Xem lại buổi phỏng vấn | `GET /media/sessions/:sessionId`, `GET /history/:sessionId`, `GET /reports/:sessionId/audit` |
| UC-G6 | Xuất báo cáo | Trang `/reports/:sessionId/print` (in / lưu PDF bằng trình duyệt) |
| UC-G7 | Xem lịch sử | `GET /history` |
| UC-H1 | Quản lý kho câu hỏi | Nhóm endpoint `/question-bank` |
| UC-H2 | Xem analytics | `GET /analytics` |
| UC-H3 | Xoá media hết hạn | `RetentionService.purgeExpiredMedia` (chu kỳ 24h) |
| UC-H4 | Cấu hình vận hành nền tảng (TTS/STT) | `GET /settings`, `PATCH /settings/:key`, `POST /settings/bulk` (admin); `GET /internal/settings` (AI Service đọc nội bộ, làm mới 60s) |
