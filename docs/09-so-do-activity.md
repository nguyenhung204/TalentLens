# 09. Sơ đồ Activity

> *Chương này mô tả các luồng hoạt động (activity flow) của những nghiệp vụ cốt lõi,
> bao gồm cả nhánh rẽ điều kiện và nhánh lỗi, theo đúng cài đặt trong mã nguồn. So
> với use case (Chương 04) nhìn từ góc độ "ai làm gì", sơ đồ activity ở đây trả lời
> câu hỏi "hệ thống thực thi tuần tự thế nào, ở đâu có thể thất bại, và thất bại thì
> chuyển sang trạng thái nào".*

## 9.1. Đăng ký tài khoản

```mermaid
flowchart TD
    START([Bắt đầu]) --> INPUT["Nhận RegisterDto:<br/>email, password, account_type,<br/>full_name, company_name?"]
    INPUT --> VALIDATE{"ValidationPipe<br/>hợp lệ?"}
    VALIDATE -->|Không| E400(["400 Bad Request"])
    VALIDATE -->|Có| NORM["Chuẩn hoá email:<br/>trim + toLowerCase"]
    NORM --> EXISTS{"Email đã có<br/>trong users?"}
    EXISTS -->|Có| E409(["409 Email already registered"])
    EXISTS -->|Không| HASH["bcrypt.hash password, cost 10"]
    HASH --> BEGIN["BEGIN transaction"]
    BEGIN --> TYPE{"account_type"}

    TYPE -->|hr| CNAME{"company_name<br/>có giá trị?"}
    CNAME -->|Không| RB1["ROLLBACK"] --> E400B(["400 Company name is required for HR"])
    CNAME -->|Có| CORP{"assertCorporateEmail<br/>hợp lệ?"}
    CORP -->|Không| RB2["ROLLBACK"] --> E400C(["400 Invalid corporate email address"])
    CORP -->|Có| INSHR["INSERT users<br/>roles = candidate + recruiter"]
    INSHR --> INSPROF1["INSERT profiles"]
    INSPROF1 --> INSORG["INSERT organizations<br/>name, slug, email_domain"]
    INSORG --> INSMEM["INSERT organization_members<br/>role = owner"]
    INSMEM --> COMMIT["COMMIT"]

    TYPE -->|candidate| INSCAND["INSERT users<br/>roles = candidate"]
    INSCAND --> INSPROF2["INSERT profiles"]
    INSPROF2 --> LINKC["linkCandidateByEmail:<br/>gắn candidates.user_id theo email"]
    LINKC --> COMMIT

    COMMIT --> ISSUE["issueSession:<br/>ký JWT RS256 (900s)<br/>+ mint refresh token 64 byte"]
    ISSUE --> REDIS["Redis SET refresh_token:sha256(token)<br/>= userId, EX 7 ngày"]
    REDIS --> COOKIE["Set-Cookie access_token (path /)<br/>Set-Cookie refresh_token (path /auth)<br/>cả hai httpOnly"]
    COOKIE --> R201(["201 { user: id, email, roles }"])

    BEGIN -.->|"lỗi SQL 23505"| RB3["ROLLBACK"] --> E409B(["409 Email or organization slug already in use"])
    BEGIN -.->|"lỗi khác"| RB4["ROLLBACK"] --> ETHROW(["Ném lại lỗi"])
```

## 9.2. Luân chuyển refresh token

```mermaid
flowchart TD
    START([POST /auth/refresh]) --> CSRF{"assertTrustedCookieOrigin<br/>(chỉ kiểm khi COOKIE_SAMESITE = none)<br/>Origin/Referer thuộc allowlist CORS?"}
    CSRF -->|Không| E403O(["403 Untrusted Origin/Referer for cookie auth"])
    CSRF -->|Có| READ["Đọc cookie refresh_token<br/>(không có request body)"]
    READ --> EMPTY{"Có token?"}
    EMPTY -->|Không| CONSUME
    EMPTY -->|Có| CONSUME["RefreshTokenStore.consume:<br/>Redis GETDEL refresh_token:sha256(token)"]
    CONSUME --> FOUND{"Thu được userId?"}
    FOUND -->|Không| TOMB{"Có tombstone<br/>refresh_token_consumed:sha256(token)?"}
    TOMB -->|"Có (token đã xoay bị phát lại)"| REVOKEALL["revokeAll(userId):<br/>thu hồi toàn bộ refresh token của user"]
    TOMB -->|Không| CLEAR1
    REVOKEALL --> CLEAR1["clearAuthCookies:<br/>xoá cả 2 cookie"]
    CLEAR1 --> E401(["401 Invalid or expired refresh token"])
    FOUND -->|Có| USER{"users có<br/>userId này?"}
    USER -->|Không| CLEAR2["clearAuthCookies"]
    CLEAR2 --> E401B(["401 User not found"])
    USER -->|Có| ISSUE["issueSession:<br/>JWT mới + refresh token mới"]
    ISSUE --> SET["Set-Cookie cả 2 token mới"]
    SET --> R200(["200 { user }"])
```

Điểm then chốt: `GETDEL` là lệnh **nguyên tử** — token cũ bị xoá ngay khi được đọc, nên
một refresh token chỉ dùng được đúng một lần. Token bị phát lại hoặc dùng đồng thời sẽ
không thu được `userId` và bị từ chối. Mỗi token đã đổi còn để lại một *tombstone*
(`refresh_token_consumed:{sha256}`, sống bằng TTL của refresh token); nếu tombstone bị
xuất trình lại thì coi như token đã lộ và `revokeAll` thu hồi mọi refresh token của user đó
(không có khoảng ân hạn).

## 9.3. Tải CV lên và phân tích tự động

```mermaid
flowchart TD
    START([Client cần tải CV]) --> REQ["POST /cv/upload-url<br/>{ filename, file_size }"]
    REQ --> V1{"Đuôi .pdf<br/>và 1 byte ≤ size ≤ 10 MB?"}
    V1 -->|Không| E400(["400 Invalid file format. Only PDF files are accepted.<br/>hoặc File size must be greater than 0.<br/>hoặc File size exceeds maximum allowed size of 10MB."])
    V1 -->|Có| PRESIGN["Sinh presigned PUT URL trên MinIO"]
    PRESIGN --> RET1["Trả { upload_url, file_id, ... }"]
    RET1 --> PUT["Client PUT tệp trực tiếp lên MinIO"]
    PUT --> CONFIRM["POST /cv/confirm-upload<br/>{ file_id, file_size, original_filename }"]

    CONFIRM --> TX["BEGIN transaction"]
    TX --> INSCV["INSERT cv_documents<br/>processing_status = pending"]
    INSCV --> INSOB["INSERT outbox_events<br/>topic = cv.uploaded"]
    INSOB --> CMT["COMMIT"]
    CMT --> RET2(["201 bản ghi cv_documents"])

    CMT --> RELAY["OutboxRelayWorker<br/>(chu kỳ 2s)"]
    RELAY --> KAFKA1["Kafka: cv.uploaded<br/>header event_id"]
    KAFKA1 --> AICONS["ai-service-consumer nhận"]
    AICONS --> DUP{"event_id đã<br/>xử lý?"}
    DUP -->|Có| SKIP(["Bỏ qua"])
    DUP -->|Không| FIELDS{"Có đủ userId,<br/>fileId, minioPath?"}
    FIELDS -->|Không| PERM1["PermanentMessageError<br/>→ đẩy sang topic .dlq rồi commit offset"]
    FIELDS -->|Có| SVC{"CVExtractorService<br/>đã cấu hình?"}
    SVC -->|Không| TRANS1["Ném CvUploadHandlerError<br/>(không commit offset)"]
    SVC -->|Có| EXTRACT["Tải PDF từ MinIO<br/>Trích xuất văn bản + cấu trúc"]
    EXTRACT --> OK{"Kết quả trích xuất?"}
    OK -->|"Ngoại lệ tạm thời / không tải được nguồn"| TRANS3["Ném CvUploadHandlerError<br/>(retry)"]
    OK -->|"result.success = false hoặc lỗi nội dung"| PERM2["Ghi log lỗi, return<br/>(PDF hỏng = lỗi vĩnh viễn)"]
    OK -->|Có| PROD{"Kafka producer<br/>đã cấu hình?"}
    PROD -->|Không| TRANS2["Ném CvUploadHandlerError"]
    PROD -->|Có| PUB["Phát cv.processed<br/>{ userId, fileId, structuredData }"]

    PUB --> AICONS2["ai-service-consumer nhận cv.processed<br/>(handle_cv_processed_for_analysis;<br/>payload sai → PermanentMessageError)"]
    AICONS2 --> CACHE["Ghi đệm cv_structured_data<br/>ON CONFLICT (file_id) DO UPDATE"]
    CACHE --> ANALYZE["cv_analysis_service.analyze_sync"]
    ANALYZE --> AOK{"Thành công?"}
    AOK -->|"Lỗi tạm thời (DB, Kafka, LLM 429/timeout)"| ARETRY["Ném lại để consumer retry rồi dead-letter"]
    AOK -->|"Lỗi nội dung"| FAIL["Phát cv.analysis.failed<br/>{ error, failureReason }"]
    AOK -->|Có| SAVE["Lưu cv_analysis_results<br/>UNIQUE (user_id, file_id, language)"]
    SAVE --> DONE["Phát cv.analysis.completed"]
    DONE --> AUTOM["Nếu CV gắn với JD của chiến dịch:<br/>tự đối sánh CV–JD → cv_jd_match_results<br/>+ phát cv.jd_match.completed (source=campaign_auto)"]

    PUB --> GWCV["api-gateway-cv-consumer:<br/>cập nhật cv_documents và mục cv_import_items<br/>(nếu CV thuộc luồng nhập theo lô)"]
```

Điểm thiết kế: handler **phân biệt lỗi nội dung với lỗi hạ tầng**. Payload thiếu trường là
`PermanentMessageError` (dead-letter ngay sang `<topic>.dlq`); PDF hỏng được coi là vĩnh viễn
và đánh dấu đã xử lý để không retry vô hạn. Lỗi hạ tầng ném `CvUploadHandlerError` để
consumer không commit offset và chờ redeliver; việc phát `cv.processed` thất bại chỉ được
thử lại bước phát, không chạy lại trích xuất/OCR.

## 9.4. HR thiết lập chiến dịch và phát hành thư mời

```mermaid
flowchart TD
    START([HR đăng nhập]) --> ORG{"Đã có tổ chức?"}
    ORG -->|"Không (đăng ký mới với account_type=hr)"| AUTOORG["Tự động tạo organizations<br/>+ organization_members role=owner"]
    ORG -->|Có| JD
    AUTOORG --> JD["POST /job-descriptions<br/>hoặc dùng JD có sẵn"]
    JD --> CAMP{"Tạo chiến dịch<br/>kiểu nào?"}
    CAMP -->|Rời| C1["POST /campaigns"]
    CAMP -->|Kèm JD| C2["POST /campaigns/with-jd<br/>(tạo JD + campaign một lượt)"]
    C1 --> DRAFT["campaigns.status = draft"]
    C2 --> DRAFT

    DRAFT --> ADDCAND{"Thêm ứng viên<br/>bằng cách nào?"}
    ADDCAND -->|Từng người| SINGLE["POST /campaigns/:id/candidates<br/>{ email, full_name, phone? }"]
    ADDCAND -->|Nhập theo lô| BULK["Luồng cv-import<br/>(xem 9.5)"]
    SINGLE --> CV{"Gắn CV?"}
    CV -->|Có, CV đã tồn tại| ATTACH["POST .../candidates/:cid/cv<br/>{ cv_document_id }"]
    CV -->|Có, tải mới| UPCV["POST .../candidates/:cid/cv/upload-url<br/>→ PUT MinIO<br/>→ POST .../cv/confirm"]
    CV -->|Không| QUEST
    ATTACH --> QUEST
    UPCV --> QUEST
    BULK --> QUEST

    QUEST["Soạn bộ câu hỏi"] --> RECO{"Dùng gợi ý?"}
    RECO -->|"Có, từ kho"| GETRECO["GET .../questions/recommendations<br/>Lọc trước theo tag nhóm HR của JD<br/>(tối đa JD_PREFILTER_LIMIT = 300 câu system),<br/>chấm điểm: competency 0.5 + keyword 0.25 +<br/>category 0.1 + độ khó 0.08 + nhóm HR 0.07,<br/>rồi đa dạng hoá theo facet"]
    RECO -->|"Có, AI đề xuất"| AIQ["POST .../questions/ai-propose<br/>(tối đa 3 lần / 24h mỗi chiến dịch,<br/>GET .../ai-propose-status)"]
    RECO -->|Không| PUTQ
    AIQ --> PUTQ
    GETRECO --> PUTQ["PUT /campaigns/:id/questions<br/>(THAY THẾ TOÀN BỘ)"]
    PUTQ --> QV{"status là draft<br/>hoặc published?"}
    QV -->|Không| EQ1(["400 Questions can only be edited<br/>for draft or published campaigns"])
    QV -->|Có| QV2{"Có ít nhất<br/>1 câu hỏi?"}
    QV2 -->|Không| EQ2(["400 At least one question is required"])
    QV2 -->|Có| DELINS["Transaction:<br/>DELETE campaign_questions<br/>+ INSERT danh sách mới"]

    DELINS --> PUB["POST /campaigns/:id/publish<br/>(chỉ khi status = draft, có câu hỏi,<br/>không còn mục cv-import chưa chốt)<br/>status → published, emit campaign.updated"]
    PUB --> INVITE["POST /invites (hoặc /invites/prepare)<br/>{ campaign_id, candidate_id, expires_at? }"]
    INVITE --> IACC{"Campaign thuộc tổ chức của HR<br/>và status = published?"}
    IACC -->|Không| EI3(["404 Campaign not found or access denied<br/>hoặc 400 Campaign must be published<br/>before generating invites"])
    IACC -->|Có| IEXP{"Campaign đã hết hạn<br/>(campaigns.expires_at)?"}
    IEXP -->|Có| EI4(["410 Campaign has expired"])
    IEXP -->|Không| IDUP{"Đã có invite PENDING còn hạn<br/>cho cặp campaign-candidate?"}
    IDUP -->|Có| IRET(["Trả lại invite đó (idempotent)"])
    IDUP -->|Không| IQ{"Campaign có<br/>câu hỏi nào?"}
    IQ -->|Không| EI1(["400 Campaign needs at least one interview<br/>question before generating invites"])
    IQ -->|Có| SNAP["Đọc campaign_questions<br/>ORDER BY sort_order, created_at<br/>→ dựng questions_snapshot"]
    SNAP --> TOKEN["Sinh token 32 byte base64url<br/>expires_at = min(expires_at truyền vào<br/>hoặc now + 7 ngày, campaigns.expires_at)"]
    TOKEN --> INSINV["INSERT ... SELECT với điều kiện:<br/>cặp campaign-candidate tồn tại<br/>AND người gọi là thành viên tổ chức<br/>AND campaign.status = published"]
    INSINV --> IROW{"Có hàng<br/>được chèn?"}
    IROW -->|Không| EI2(["404 Published campaign candidate<br/>not found or access denied"])
    IROW -->|Có| SETPEND["campaign_candidates.status = PENDING"]
    SETPEND --> RETINV(["201 invite + invite_url = /i/{token}"])
    RETINV -.-> MAILNOTE["Email mời được xử lý riêng qua module mail (xem §9.15)"]
```

Quy tắc quan trọng: `questions_snapshot` đóng băng bộ câu hỏi tại thời điểm phát hành thư
mời. HR sửa `campaign_questions` sau đó **không** ảnh hưởng các link mời đã gửi.

## 9.5. Nhập CV theo lô

```mermaid
flowchart TD
    START([HR mở chiến dịch]) --> BATCH["POST .../cv-import/batches<br/>→ cv_import_batches status=open"]
    BATCH --> LOOP{"Còn tệp<br/>cần tải?"}
    LOOP -->|Có| URL["POST .../batches/:batchId/upload-url<br/>{ filename (.pdf), file_size ≤ 10 MB }"]
    URL --> ITEM["Tạo cv_import_items<br/>status = pending_upload<br/>lưu file_id (tách khỏi cv_document_id)"]
    ITEM --> PUT["Client PUT tệp lên MinIO"]
    PUT --> CONF["POST .../batches/:batchId/confirm<br/>{ import_item_id, file_id, file_size, original_filename }"]
    CONF --> UPLOADED["status = extracting<br/>(gắn cv_document_id, phát cv.uploaded)"]
    UPLOADED --> EXTRACT["Khi nhận cv.processed (api-gateway-cv-consumer):<br/>trích email, họ tên, điện thoại,<br/>kỹ năng, structured_preview"]
    EXTRACT --> QUALITY{"Đủ email<br/>và họ tên?"}
    QUALITY -->|Có| READY["status = ready"]
    QUALITY -->|Không| REVIEW["status = needs_review"]
    EXTRACT -->|"Email trùng ứng viên đã có trong chiến dịch"| DUP["status = duplicate"]
    READY --> LOOP
    REVIEW --> LOOP
    DUP --> LOOP

    LOOP -->|Không| LIST["GET .../cv-import/items<br/>xem danh sách nháp"]
    LIST --> DECIDE{"Xử lý từng mục"}
    DECIDE -->|Cần sửa| PATCH["PATCH .../cv-import/items/:itemId<br/>sửa email / họ tên / điện thoại"]
    DECIDE -->|Bỏ| DEL["DELETE .../cv-import/items/:itemId"]
    DECIDE -->|Chốt| CONFIRM["POST .../cv-import/items/:itemId/confirm<br/>{ email, full_name, phone? }<br/>(chỉ khi status needs_review / ready / duplicate)"]
    PATCH --> DECIDE
    CONFIRM --> DUPCHK{"Email đã thuộc ứng viên khác<br/>trong chiến dịch?"}
    DUPCHK -->|Có| EDUP(["status = duplicate, ROLLBACK<br/>400 A candidate with this email is already in the campaign"])
    DUPCHK -->|Không| CREATE["UPSERT candidates ON CONFLICT (organization_id, email)<br/>+ UPSERT campaign_candidates status = PENDING<br/>+ gán candidate_id, organization_id cho cv_documents"]
    CREATE --> CONFIRMED["status = confirmed"]
    CONFIRMED --> MORE{"Còn mục<br/>chưa chốt?"}
    MORE -->|Có| DECIDE
    MORE -->|Không| END([Hoàn tất nhập lô])
```

## 9.6. Ứng viên nhận thư mời và vào phòng phỏng vấn

```mermaid
flowchart TD
    START([Ứng viên mở link /i/:token]) --> VERIFY["GET /invites/verify/:token<br/>(@Public)"]
    VERIFY --> EXP["expireIfNeeded:<br/>UPDATE status=EXPIRED nếu quá hạn<br/>và đang PENDING/IN_PROGRESS"]
    EXP --> FOUND{"Invite tồn tại?"}
    FOUND -->|Không| E404(["404 Invite not found"])
    FOUND -->|Có| SHOW["Trả: status, campaign_title,<br/>organization_name, screen_recording,<br/>candidate_email_hint (đã che),<br/>requires_auth=true, expires_at, language"]
    SHOW --> LOGIN{"Đã đăng nhập?"}
    LOGIN -->|Không| DOLOGIN["Đăng nhập / Đăng ký"]
    DOLOGIN --> CLAIM
    LOGIN -->|Có| CLAIM["POST /invites/:token/claim"]

    CLAIM --> LOCK["BEGIN + SELECT ... FOR UPDATE<br/>OF invites, candidates, campaign_candidates"]
    LOCK --> C1{"Còn hạn?"}
    C1 -->|Không| SETEXP["UPDATE invites + campaign_candidates<br/>= EXPIRED, COMMIT"]
    SETEXP --> E410A(["410 Invite has expired"])
    C1 -->|Có| C2{"status ≠ REVOKED<br/>và ≠ EXPIRED?"}
    C2 -->|Không| E410B(["410 Invite has been revoked<br/>(hoặc 410 Invite has expired)"])
    C2 -->|Có| C3{"status ≠ COMPLETED?"}
    C3 -->|Không| E410C(["410 Interview is already complete"])
    C3 -->|Có| C4{"Email tài khoản khớp<br/>email ứng viên?"}
    C4 -->|Không| E403A(["403 Authenticated account email<br/>does not match the candidate"])
    C4 -->|Có| C5{"candidates.user_id chưa gán<br/>hoặc trùng người gọi?"}
    C5 -->|Không| E403B(["403 Candidate is linked<br/>to another account"])
    C5 -->|Có| C6{"Campaign có<br/>job_description_id?"}
    C6 -->|Không| E400(["400 Campaign needs a job description<br/>before an interview can start"])
    C6 -->|Có| LINK["UPDATE candidates.user_id = người gọi"]

    LINK --> HASSESS{"invites.session_id đã có<br/>và phiên đó không phải system_failed?"}
    HASSESS -->|Không| NEWSESS["INSERT interview_sessions<br/>status=created, started_at=NOW()<br/>+ campaign_id, candidate_id, invite_id<br/>+ INSERT outbox session.created"]
    HASSESS -->|Có| REUSE["Dùng lại session_id<br/>(resume = true)"]
    NEWSESS --> UPINV["UPDATE invites: status=IN_PROGRESS,<br/>session_id, consumed_at=COALESCE(...)"]
    REUSE --> UPINV
    UPINV --> UPCC["UPDATE campaign_candidates<br/>status = IN_PROGRESS"]
    UPCC --> CMT["COMMIT"]

    CMT --> GRPC["gRPC InitiateWorkflow<br/>(cho cả session mới lẫn resume)"]
    GRPC --> GOK{"Thành công?"}
    GOK -->|Không| E503A(["503 Interview engine is temporarily unavailable<br/>(outbox session.created sẽ thử lại)"])
    GOK -->|Có| SCOPED["Đọc consents của phiên → has_consent<br/>Ký JWT phạm vi session (TTL 7200s):<br/>thêm session_id, campaign_id,<br/>candidate_id, invite_id"]
    SCOPED --> SETCK["Controller bóc access_token khỏi body<br/>→ Set-Cookie access_token"]
    SETCK --> RET(["201 { session_id, resume, language,<br/>has_consent, consent_accepted_at }"])

    RET --> CONSENT["POST /consents<br/>{ mic, camera, screen, llm_processing, retention_days }"]
    CONSENT --> DEVICE["Kiểm tra thiết bị:<br/>micro, camera, chia sẻ màn hình"]
    DEVICE --> STARTITV["POST /interviews/sessions/:id/start"]
    STARTITV --> CONS{"Session của người gọi<br/>và có consent hợp lệ?"}
    CONS -->|Không| E403C(["403 Consent required before starting interview"])
    CONS -->|Có| SS{"status?"}
    SS -->|interviewing| IDEMS(["Trả session ngay (idempotent)"])
    SS -->|"khác created / system_failed / starting"| E400B(["400 Cannot start session in {status}"])
    SS -->|"created / system_failed"| SETITV["status = starting<br/>(khi LIVE_SESSION_CAPACITY > 0: đếm chỗ + chuyển trạng thái<br/>nguyên tử, hết chỗ → 503 CAPACITY_FULL)"]
    SS -->|starting| ENSURE
    SETITV --> ENSURE["gRPC InitiateWorkflow<br/>(bảo đảm workflow tồn tại)"]
    ENSURE --> ALREADY{"Lỗi khớp<br/>already started/exists?"}
    ALREADY -->|Có| DEBUG["Ghi log debug — trường hợp bình thường"]
    ALREADY -->|Không, lỗi khác| E503B(["503 Interview engine is temporarily unavailable"])
    ALREADY -->|Không lỗi| CONFIRMED["confirmInterviewStarted:<br/>status = interviewing"]
    DEBUG --> CONFIRMED
    CONFIRMED --> WS["Mở WebSocket /interview<br/>→ luồng 9.7"]
```

## 9.7. Vòng lặp phỏng vấn thoại

```mermaid
flowchart TD
    START([WebSocket đã xác thực]) --> JOIN["Emit session:join { sessionId }"]
    JOIN --> OWN{"Sở hữu session?"}
    OWN -->|Không| WSE1(["WsException Forbidden<br/>hoặc Session not found"])
    OWN -->|Có| PREP["Gán client.data.sessionId<br/>Join room session:{id}<br/>Nạp language_preference + hotwords STT"]
    PREP --> UNLOCK["Người dùng bấm Start<br/>(mở khoá autoplay audio)"]
    UNLOCK --> JOINED["Emit session:joined"]
    JOINED --> NOTIFY["gRPC NotifyCandidateEvent(joined)<br/>→ signal candidate_event"]
    NOTIFY --> WFDEAD{"Lỗi khớp<br/>already completed / not found?"}
    WFDEAD -->|Có| COMPLETE1["Emit session:complete<br/>(không để client chờ mãi)"]
    WFDEAD -->|Không| PENDING{"Có câu hỏi<br/>đang treo?"}
    PENDING -->|Có| REPLAY["Phát lại session:question + TTS"]
    PENDING -->|Không| GREET
    REPLAY --> GREET

    GREET["Workflow sinh lời chào<br/>→ Kafka workflow.question_generated topic=greeting"] --> EMITG["Gateway: cache + emit session:question<br/>+ gRPC GenerateTTS"]
    EMITG --> TTSG["Stream AudioChunk → emit audio:response"]
    TTSG --> READY["Ứng viên bấm 'Tôi đã sẵn sàng'<br/>→ emit session:ready"]
    READY --> CANCEL["cancelTTS (barge-in)<br/>+ NotifyCandidateEvent(ready)"]
    CANCEL --> Q1["Workflow sinh câu hỏi 1"]

    Q1 --> TURN["=== MỘT LƯỢT HỘI THOẠI ==="]
    TURN --> EMITQ["Gateway emit session:question<br/>+ GenerateTTS → audio:response"]
    EMITQ --> PAUSEIN["pauseInactivityDetection<br/>(khoảng lặng khi phát TTS không tính là mất kết nối)"]
    PAUSEIN --> LISTEN["Client thu micro<br/>emit audio:chunk (binary)"]
    LISTEN --> FLOW{"Tín hiệu flow<br/>từ AI Service?"}
    FLOW -->|WAIT| BUF["Đệm chunk<br/>emit stream:status=buffering"]
    BUF --> OVER{"Đệm tràn?"}
    OVER -->|Có| LOSS["emit stream:data_loss { droppedBytes }"]
    OVER -->|Không| FLOW
    LOSS --> FLOW
    FLOW -->|READY| FWD["Xả đệm + chuyển tiếp qua gRPC StreamAudio<br/>emit stream:status=connected"]
    FWD --> STT["AI Service: VAD → Whisper"]
    STT --> PART["TranscriptionResult partial<br/>→ emit transcript:partial"]
    PART --> STT
    STT --> FIN["TranscriptionResult final"]
    FIN --> GATE{"evaluateTranscriptFinal<br/>shouldSubmit?"}
    GATE -->|Không| STT
    GATE -->|Có| EMITF["emit transcript:final"]

    EMITF --> ANSWER{"Ứng viên<br/>có nói?"}
    ANSWER -->|Có| POST["POST /interviews/answers"]
    ANSWER -->|"Không (im lặng)"| NOANS["emit session:no_answer<br/>{ questionId, questionIndex }"]

    POST --> BLOCKED{"status thuộc completed/forfeited/<br/>paused/awaiting_media/evaluating/system_failed?"}
    BLOCKED -->|Có| E400(["400 Cannot submit answers<br/>when session status is ..."])
    BLOCKED -->|Không| CLAIM{"Khoá hàng session (FOR UPDATE), kiểm tra lại status<br/>createOrGet interview_answer_submissions<br/>(submission_id, payload_hash)"}
    CLAIM -->|"Trùng submission_id, payload khác"| E409(["409 submission_id was already used<br/>with a different answer payload"])
    CLAIM -->|"Trùng, cùng payload"| RETQA["Trả { submission_id, status: accepted } (idempotent)"]
    CLAIM -->|Mới| UPSERT["Chỉ ghi hàng relay bền vững<br/>(KHÔNG ghi interview_qa ở bước này)<br/>trả { submission_id, status: pending }"]
    UPSERT --> WAKE["answerSubmissionRelay.wake()<br/>emit session:processing"]
    WAKE --> RELAY2["AnswerSubmissionRelayWorker (poll 500ms + lease):<br/>gRPC SubmitAnswer → signal submit_answer<br/>(retry mãi, đóng khi nhận workflow.answer_processed)"]
    RELAY2 --> HEART["Client có thể GET .../submissions/:submissionId<br/>để phục hồi trạng thái"]

    NOANS --> IDOR["sessionId lấy từ client.data<br/>(chống IDOR)"]
    IDOR --> DUPN{"questionIndex<br/>trùng lần trước?"}
    DUPN -->|Có| IGNORE(["Bỏ qua"])
    DUPN -->|Không| SIGEMPTY["gRPC SubmitAnswer<br/>answerText = ''"]
    SIGEMPTY --> HEART

    HEART --> CLAIMW{"Workflow claimAnswerSubmission:<br/>turn_id = ActiveTurnID, đúng câu hỏi hiện tại<br/>và submission_id chưa xử lý?"}
    CLAIMW -->|Không| RECEIPT0["Phát workflow.answer_processed<br/>status = STALE_TURN hoặc duplicate<br/>(không route, không ghi điểm)"]
    CLAIMW -->|Có| VINT{"Voice-intent fast path:<br/>'nhắc lại câu hỏi' (repeat) hoặc<br/>'để tôi suy nghĩ' (hold)?"}
    VINT -->|"Có (không gọi LLM, không chấm điểm,<br/>repeat tối đa 3, hold tối đa 3)"| META0["emit lượt topic=meta: đọc lại câu hỏi / trấn an 30s<br/>appliedAction = repeat | hold"]
    VINT -->|Không| ROUTE["Workflow gọi activity RouteNextTurn"]
    ROUTE --> ACT{"Hành động<br/>sau khi áp trần + relevance guard"}
    ACT -->|encourage| SOFT1["encourageCount++ (tối đa 2, sau đó next)<br/>emit lượt phụ topic=encourage"]
    ACT -->|clarify| SOFT2["clarifyCount++ (tối đa 2; lần 2 chỉ khi câu trả lời đủ dài)<br/>emit lượt phụ topic=clarify"]
    ACT -->|redirect| SOFT3["consecutiveRedirects++ (tối đa 1 liên tiếp)<br/>emit lượt phụ topic=redirect"]
    ACT -->|"follow_up / confirm"| SOFT4["followUpDepth++ hoặc xác nhận chủ đề đang treo<br/>emit lượt phụ topic=follow_up | confirm"]
    ACT -->|meta| SOFT5["metaCount++ (tối đa 3 mỗi câu hỏi, quá thì next)<br/>emit lượt phụ topic=meta, không ghi PendingAnswer"]
    ACT -->|wait| WAITA["Không phát gì, giữ mic mở"]
    ACT -->|next| NEXT{"Đã là câu hỏi cuối<br/>(isFinalQuestion)?"}
    META0 --> TURN
    SOFT1 --> TURN
    SOFT2 --> TURN
    SOFT3 --> TURN
    SOFT4 --> TURN
    SOFT5 --> TURN
    WAITA --> TURN
    NEXT -->|Không| GEN["Sinh câu hỏi kế tiếp<br/>Reset bộ đếm soft-turn (encourage, clarify, redirect,<br/>meta, repeat/hold, follow-up) về 0<br/>Ghép câu bridge vào đầu câu hỏi"]
    GEN --> TURN
    NEXT -->|Có| CLOSING["emit lượt topic=closing"]
    CLOSING --> CONCLUDE["Gateway: beginSessionConcluding<br/>khoá micro + TTS chào kết"]
    CONCLUDE --> HANDSHAKE{"Nhận tts:playback_finished<br/>trong fallbackTtlMs?"}
    HANDSHAKE -->|Có| TERM1["emit session:terminated reason=handshake"]
    HANDSHAKE -->|Không| TERM2["emit session:terminated reason=timeout"]
    TERM1 --> UPLOAD["Luồng tải media → 9.9"]
    TERM2 --> UPLOAD
```

Ghi chú: lượt im lặng (`session:no_answer` hoặc `answerText` rỗng) được trả lời bằng thang
định trước, **không gọi LLM**: client báo một khoảng im lặng mỗi
`SilenceNudgeIntervalSeconds` = 15s; nhắc nhẹ lần 1 (~15s), nhắc lần 2 kèm gợi ý "nói *repeat the
question*" (~30s); đủ `SilenceNudgesBeforeAdvance` = 2 lần nhắc thì lần im lặng kế
(~45s) chuyển sang câu hỏi tiếp. Khoảng im lặng nằm trong cửa sổ "hold" (30s) không làm thang
tiến lên. Bộ đếm `encourage`/`clarify`/`redirect`/`meta` do workflow áp trần (xem
`applyRouteCaps`), không phải prompt. Hết `timeout` của phiên cũng kết thúc vòng hỏi.

## 9.8. Xử lý vi phạm proctoring

```mermaid
flowchart TD
    START([Client phát hiện vi phạm]) --> DETECT{"Loại vi phạm"}
    DETECT -->|"Chuyển tab / ẩn trang"| R1["reasons = [tab_hidden] (hoặc page_hide)"]
    DETECT -->|"Dừng chia sẻ màn hình"| R2["reasons = [screen_share_stopped]"]
    DETECT -->|"Thoát fullscreen"| R3["reasons = [fullscreen_exit]"]
    DETECT -->|"Camera dừng"| R4["reasons = [camera_stopped]"]
    DETECT -->|"Mất khuôn mặt / nhìn đi chỗ khác"| R5["reasons = [face_not_detected] / [looking_away]"]
    R1 --> POST
    R2 --> POST
    R3 --> POST
    R4 --> POST
    R5 --> POST

    POST["POST /interviews/sessions/:id/interrupt<br/>{ reasons[], question_index, client_metadata? }"] --> LOCK["BEGIN + SELECT ... FOR UPDATE"]
    LOCK --> EXIST{"Session của<br/>người gọi?"}
    EXIST -->|Không| E404(["404 Interview session not found"])
    EXIST -->|Có| TERMINAL{"status thuộc completed/forfeited/<br/>awaiting_media/evaluating/system_failed?"}
    TERMINAL -->|Có| CMT1["COMMIT<br/>trả kết quả hiện tại<br/>KHÔNG tăng attempt_count"]
    TERMINAL -->|Không| PAUSED{"status =<br/>paused?"}

    PAUSED -->|Có| REASSERT["ensureTtsSuspended<br/>(phòng lượt soft-turn muộn)"]
    REASSERT --> LOGONLY["INSERT session_interrupt_events<br/>KHÔNG tăng attempt_count"]
    LOGONLY --> CMT2["COMMIT, trả kết quả"]

    PAUSED -->|Không| WARN{"Mọi reason thuộc nhóm cảnh báo?<br/>(fullscreen_exit, camera_stopped,<br/>looking_away, face_not_detected)"}
    WARN -->|Có| KEEP["attempt_count giữ nguyên"]
    WARN -->|Không| INC["attempt_count += 1"]
    KEEP --> FORF
    INC --> FORF{"Có reason nghiêm trọng (tab_hidden, page_hide)<br/>VÀ attempt_count ≥ max_attempts (3)?"}
    FORF -->|Có| SETF["status = forfeited<br/>forfeited = true"]
    FORF -->|Không| SETP["status = paused<br/>forfeited = false"]
    SETF --> UPD
    SETP --> UPD["UPDATE interview_sessions:<br/>status, attempt_count,<br/>current_question_index,<br/>paused_at = NOW(),<br/>last_interrupt_reason = reasons.join(', ')"]
    UPD --> INSEV["INSERT session_interrupt_events<br/>{ attempt_number, question_index,<br/>reasons[], client_metadata }"]
    INSEV --> INSTECH["INSERT technical_media_events<br/>MỘT BẢN GHI CHO MỖI reason<br/>value_json = { attempt }"]
    INSTECH --> CMT3["COMMIT"]
    CMT3 --> FSIG{"forfeited?"}
    FSIG -->|Có| WFSIG["gRPC NotifySessionForfeited<br/>→ workflow kết thúc, không chấm điểm"]
    FSIG -->|Không| WSE
    WFSIG --> WSE["sendSessionInterrupted:<br/>ensureTtsSuspended (huỷ TTS đang phát,<br/>chốt cờ tạm ngưng)<br/>emit session:interrupted"]

    WSE --> UI{"forfeited?"}
    UI -->|Có| GAMEOVER(["UI: buổi phỏng vấn kết thúc<br/>không thể tiếp tục"])
    UI -->|Không| MODAL["UI: hiện modal 'đã tạm dừng'<br/>hiển thị attempts_remaining"]
    MODAL --> RESUME["POST /interviews/sessions/:id/resume"]
    RESUME --> RLOCK["BEGIN + SELECT ... FOR UPDATE"]
    RLOCK --> RCONS{"Có consent hợp lệ?"}
    RCONS -->|Không| E403C(["403 Consent required before resuming interview"])
    RCONS -->|Có| RF{"status = forfeited?"}
    RF -->|Có| E403A(["403 Maximum violation attempts<br/>reached. Session forfeited."])
    RF -->|Không| RA{"attempt_count ≥<br/>max_attempts?"}
    RA -->|Có| E403B(["403 No attempts remaining.<br/>Session cannot be resumed."])
    RA -->|Không| RS{"status?"}
    RS -->|interviewing| IDEM["COMMIT không đổi trạng thái<br/>(idempotent — client có thể đã<br/>tạm dừng cục bộ)"]
    RS -->|paused| SETI["UPDATE status = interviewing<br/>paused_at = NULL"]
    RS -->|Khác| E400(["400 Cannot resume session<br/>with status {status}"])
    IDEM --> CKPT
    SETI --> CKPT["Lấy checkpoint:<br/>completed_qa, current_question_index, total_questions,<br/>attempts_remaining, interrupt_events, consent"]
    CKPT --> UNSUS["sendSessionResumed:<br/>xoá cờ tạm ngưng TTS<br/>emit session:resumed"]
    UNSUS --> BACK(["Tiếp tục vòng lặp phỏng vấn"])
```

Lưu ý: chỉ `tab_hidden` / `page_hide` mới có thể dẫn tới `forfeited`. Các lý do còn lại
vẫn tạm dừng phiên và ghi `session_interrupt_events`, nhưng nhóm cảnh báo không tiêu hao lượt;
`screen_share_stopped` (và lý do lạ khác) tiêu hao lượt nhưng không tự kết thúc phiên.
Ngoài ra `AbandonedSessionReaperService` (chu kỳ 5 phút) đóng các phiên bị bỏ dở: `paused`
quá 30 phút hoặc `interviewing` quá thời lượng tối đa + 30 phút (lý do `abandoned_timeout`).
Lý do `idle_timeout` (3 phút không có đầu vào, mục 9.17) thuộc nhóm cảnh báo: tạm dừng nhưng không tiêu hao lượt.

## 9.9. Tải media và chốt manifest

```mermaid
flowchart TD
    START([Buổi phỏng vấn kết thúc]) --> LOOP{"Còn chunk<br/>chưa tải?"}
    LOOP -->|Có| RESERVE["POST /media/sessions/:id/reserve-chunk<br/>{ media_type (video | screen | audio | proctor_snapshot),<br/>question_index, chunk_index, content_type }"]
    RESERVE --> WACC{"Người gọi là<br/>chủ session?"}
    WACC -->|Không| E403(["403 Only the candidate<br/>can upload session media"])
    WACC -->|Có| GENPATH["Server sinh minio_path theo content_type khai báo:<br/>sessions/{sid}/{type}/q{qi}/chunk-{ci}-{uuid}.{webm|mp4}<br/>(proctor_snapshot: sessions/{sid}/proctor/q{qi}/snapshot-{ci}-{uuid}.jpg,<br/>có giới hạn số ảnh mỗi phiên)<br/>INSERT media_upload_reservations status=pending"]
    GENPATH --> SIGN["presignedPutObject 900s"]
    SIGN --> PUTM["Client PUT chunk lên MinIO"]
    PUTM --> VERIFY["POST /media/sessions/:id/verify-chunk<br/>{ reservation_id, byte_size }"]
    VERIFY --> RES{"Reservation<br/>tồn tại?"}
    RES -->|Không| E404(["404 Reservation not found"])
    RES -->|Có| PREFIX{"minio_path bắt đầu bằng<br/>s3://interview-platform/?"}
    PREFIX -->|Không| E400A(["400 Invalid minio path"])
    PREFIX -->|Có| STAT["verifyUploadedObject:<br/>statObject, kích thước (≤ 64 MB mỗi chunk),<br/>content-type khớp lúc reserve"]
    STAT --> EXISTS{"Đạt chính sách upload?"}
    EXISTS -->|"Không (thiếu tệp, quá cỡ, sai content-type)"| SETFAIL["status = failed<br/>(tệp sai kiểu bị xoá khỏi MinIO)"]
    SETFAIL --> E400B(["400 bị từ chối<br/>(lỗi storage tạm thời: client verify lại)"])
    EXISTS -->|Có| SETVER["status = verified<br/>byte_size = stat.size<br/>verified_at = NOW()"]
    SETVER --> LOOP

    LOOP -->|Không| FINAL["POST /media/sessions/:id/finalize-manifest<br/>{ summary }"]
    FINAL --> TX["BEGIN + SELECT interview_sessions FOR UPDATE"]
    TX --> READVER["Đọc reservation (trừ proctor_snapshot)<br/>ORDER BY media_type, question_index, chunk_index"]
    READVER --> FCHK{"Có chunk video/screen đã verified<br/>và không còn chunk video/screen pending?"}
    FCHK -->|Không| E400C(["400 No verified camera or screen media<br/>hoặc Media uploads are still pending"])
    FCHK -->|Có| REV["revision = media_manifest_revision + 1"]
    REV --> BUILD["Dựng manifest JSON từ các reservation verified:<br/>revision, chunks[], summary, finalized_at"]
    BUILD --> INSMAN["INSERT session_media_manifests<br/>is_complete = TRUE"]
    INSMAN --> UPSESS["UPDATE interview_sessions:<br/>media_manifest_revision = revision<br/>status = awaiting_media<br/>(giữ nguyên nếu đã system_failed/forfeited/completed/<br/>evaluating/evaluation_failed/media_failed)"]
    UPSESS --> MARKC["markCampaignCompleted:<br/>invites IN_PROGRESS → COMPLETED,<br/>campaign_candidates → COMPLETED"]
    MARKC --> INSSEG["UPSERT interview_media cho từng chunk<br/>start_ms/end_ms tạm = chunk_index * 10000<br/>(rich-media-worker ffprobe rồi ghi đè)"]
    INSSEG --> JOB["UPSERT rich_media_jobs<br/>status = pending, attempt_count = 0"]
    JOB --> OUTBOX["INSERT outbox_events<br/>topic = session.media_ready<br/>(cùng transaction)"]
    OUTBOX --> CMT["COMMIT"]
    CMT --> RET(["{ revision, chunk_count, is_complete: true }"])
    CMT --> RELAY["OutboxRelayWorker → Kafka"]
    RELAY --> WFSIG["workflow-service:<br/>SignalWorkflow media_ready"]
    RELAY --> RMW["rich-media-worker:<br/>enqueue_job (hàng đợi rich_media_jobs)"]
    RELAY --> IW["integrity-worker:<br/>chỉ kiểm toán nếu phiên đã forfeited"]
```

## 9.10. Chấm điểm sau buổi phỏng vấn và audit hậu kỳ

```mermaid
flowchart TD
    START([Vòng hỏi kết thúc]) --> FORF{"Phiên bị forfeited?"}
    FORF -->|Có| FEND(["Workflow kết thúc PhaseCompleted ngay:<br/>không chấm điểm, không phát session.completed"])
    FORF -->|Không| AWAIT["Workflow: PhaseAwaitingMedia"]
    AWAIT --> MSIG{"Nhận signal media_ready<br/>(từ session.media_ready) trong 15 phút?"}
    MSIG -->|Có| OFFLINE
    MSIG -->|Không, hết hạn| TIMEOUT["Ghi cảnh báo, tiếp tục<br/>Media ready timeout"]
    TIMEOUT --> OFFLINE["awaitOfflineSTT:<br/>CheckOfflineReady + chờ signal stt_offline_ready<br/>(từ stt.offline.ready), poll mỗi 30s, timeout 2 phút<br/>→ SyncPendingAnswers (nạp lại text từ interview_qa)"]
    OFFLINE --> SYNCOK{"SyncPendingAnswers<br/>thành công?"}
    SYNCOK -->|Không| PERR0["PhaseError: không chấm điểm trên state cũ"]
    SYNCOK -->|Có| EVAL["PhaseEvaluation"]

    EVAL --> HOLISTIC["activity EvaluateSession (ĐƯỜNG CHÍNH)<br/>một lượt 'Evidence Hunter' trên toàn transcript<br/>turns[] kèm expected_concepts<br/>StartToClose 120s, deadline gRPC 110s"]
    HOLISTIC --> HOK{"EvaluateSession<br/>thành công?"}
    HOK -->|Có| HRES["Kết quả holistic:<br/>overall_score, performance_rating, summary_text,<br/>strengths, areas_for_improvement, recommendations,<br/>coverage[] (covered|vague|missing),<br/>per_question[] → Evaluations"]
    HRES --> BUILDSC

    HOK -->|"Không (dự phòng)"| FANOUT["Với MỖI PendingAnswer:<br/>activity EvaluateAnswer SONG SONG"]
    FANOUT --> LLMEVAL["gRPC EvaluateAnswer (deadline 110s)<br/>run_evaluation_loop: nháp → phê bình → chỉnh sửa"]
    LLMEVAL --> COLLECT["Thu kết quả tuần tự"]
    COLLECT --> EVALERR{"Có activity<br/>nào lỗi?"}
    EVALERR -->|Có| PERR["PhaseError<br/>phát workflow.step_failed<br/>trả FinalPhase = error"]
    EVALERR -->|Không| ZERO["Thêm bản ghi điểm 0 cho mỗi câu chính<br/>đã hỏi nhưng chưa có câu trả lời"]
    ZERO --> GENSUM["activity GenerateSessionSummary<br/>với danh sách QuestionAndAnswer"]
    GENSUM -.->|"Lỗi"| PERR
    GENSUM --> RATING{"performance_rating<br/>hợp lệ (xử lý ở ai-service)?"}
    RATING -->|Không| DERIVE["rating_for_score suy ra từ overall_score:<br/>≥8.5 excellent · ≥7.0 good<br/>≥5.0 average · ≥3.0 needs improvement<br/>còn lại poor"]
    RATING -->|Có| BUILDSC
    DERIVE --> BUILDSC["PhaseSummary → PhaseCompleted<br/>Dựng ScoreEntry[]:<br/>questionIndex qua questionIndexForID<br/>(bỏ qua lượt greeting/encourage/<br/>clarify/redirect/acknowledge)"]
    BUILDSC --> EMITSC["activity EmitSessionCompleted<br/>→ Kafka session.completed"]
    EMITSC --> EMITERR{"Phát lỗi?"}
    EMITERR -->|Có| LOGONLY["Ghi log — workflow vẫn coi là hoàn thành"]
    EMITERR -->|Không| FANIN

    LOGONLY --> FANIN["=== 3 consumer nhận song song ==="]

    FANIN --> GW["api-gateway-session-completed"]
    GW --> GWTX["BEGIN transaction"]
    GWTX --> UPSESS["completeWithEvaluation: UPDATE interview_sessions<br/>status=completed, completed_at, overall_score,<br/>duration_seconds (lấy từ payload; nếu payload = 0 thì suy từ started_at),<br/>summary, coverage_json (nếu summary.coverage có mục)"]
    UPSESS --> RUN{"Có coverage?"}
    RUN -->|Có| EVRUN["INSERT evaluation_runs (completed)"]
    RUN -->|Không| QALOOP
    EVRUN --> QALOOP["Với mỗi scoreEntry: UPSERT interview_qa<br/>ON CONFLICT (session_id, question_index):<br/>score ghi đè, feedback gộp (||),<br/>text chỉ ghi đè khi không rỗng,<br/>answer_summary / expected_answer_fit / semantic_match /<br/>expected_concepts dùng COALESCE<br/>(+ evaluation_results nếu có run)"]
    QALOOP --> SYNC["markCampaignCompleted:<br/>UPDATE invites status=COMPLETED (nếu IN_PROGRESS)<br/>UPDATE campaign_candidates status=COMPLETED"]
    SYNC --> GWCMT["COMMIT"]

    FANIN --> IW["ai-service-integrity-audit<br/>(session.completed; phiên forfeited được kích từ session.media_ready)"]
    IW --> EXPECT["Tính expected_audio từ payload:<br/>len(scores) hoặc total_questions/<br/>totalQuestions/question_count"]
    EXPECT --> SCHEMA["_ensure_integrity_schema (idempotent)"]
    SCHEMA --> LATCH["wait_for_session_artifacts<br/>latch backoff luỹ thừa<br/>chờ audio + cadence lượt cuối"]
    LATCH --> AGG["Tổng hợp 3 nhóm:<br/>vision (MAX cho bộ đếm luỹ tích)<br/>cadence (từ interview_qa.feedback.proctor_signals)<br/>voice (WAV từ MinIO)"]
    AGG --> NAUD{"Số tệp audio<br/>≥ 2?"}
    NAUD -->|Không| SKIP1["voice.status =<br/>SKIPPED_INSUFFICIENT_AUDIO"]
    NAUD -->|Có| BASE["Chọn baseline: greeting / q-0 / 0.wav /<br/>question_index=0; bỏ tệp < 30720 byte;<br/>dự phòng: tệp đủ lớn có mtime sớm nhất"]
    BASE --> BOK{"Có baseline<br/>hợp lệ?"}
    BOK -->|Không| SKIP2["voice.status =<br/>SKIPPED_NO_VALID_BASELINE"]
    BOK -->|Có| ECAPA["VoiceprintAuditor.verify_session_integrity<br/>WeSpeaker ECAPA ONNX, ngưỡng cosine 0.40<br/>(VOICE_SIMILARITY_THRESHOLD)"]
    SKIP1 --> SCORE
    SKIP2 --> SCORE
    ECAPA --> SCORE["Quét second voice (persist_second_voice_events)<br/>+ build_integrity_report: vision, voice, cadence,<br/>proctoring, second_voice<br/>→ final_trust_score, integrity_tag"]
    SCORE --> UPSERTIR["UPSERT integrity_reports<br/>ON CONFLICT (session_id)"]
    UPSERTIR --> IWCMT{"UPSERT<br/>thành công?"}
    IWCMT -->|Có| COMMITIW["Commit offset Kafka"]
    IWCMT -->|Không| NOCOMMIT["KHÔNG commit → retry"]

    FANIN --> RM["ai-service-rich-media-lowprio<br/>(session.completed / session.media_ready)"]
    RM --> ENQ["enqueue_job: UPSERT rich_media_jobs status=pending<br/>(consumer chỉ ghi hàng đợi, không render)"]
    ENQ --> JOBLOOP["Job loop (+ reconcile mỗi 30s quét phiên chưa đủ đầu ra):<br/>claim_due_job (lease 2700s)<br/>→ process_session(wait_for_media = false)"]
    JOBLOOP --> DLMEDIA["Tải chunk screen + camera từ MinIO<br/>ffprobe độ dài thật → timeline câu hỏi<br/>(ghi lại start_ms/end_ms)"]
    DLMEDIA --> HASCH{"Có chunk nào?"}
    HASCH -->|Không| PFAIL["interview_pip_media status=failed"]
    HASCH -->|Có| QAAUD["Tải WAV câu trả lời từ MinIO<br/>ensure_pcm_wav_16k<br/>compute_question_timeline_offsets"]
    QAAUD --> CHAP["build_chapters_for_qa<br/>Whisper mức từ (model theo Admin setting stt.model, 1 thread)"]
    CHAP --> OFFW["Ghi lại STT offline vào interview_qa<br/>(write_back_answer_text)<br/>rồi maybe_emit_offline_ready"]
    OFFW --> WRCH["_replace_chapters:<br/>DELETE rồi INSERT ... ON CONFLICT DO UPDATE"]
    WRCH --> STITCH["Tải clip TTS + stitch_pip_from_chunks (FFmpeg)"]
    STITCH --> SOK{"Ghép thành công<br/>và đủ độ dài?"}
    SOK -->|Không| PFAIL2["status=failed<br/>(ffmpeg PiP stitch failed / PiP output is too short)"]
    SOK -->|Có| UPPIP["Upload sessions/{sid}/pip/interview-pip.mp4<br/>probe_duration_ms<br/>UPSERT status=ready"]
    UPPIP --> NOCH{"Không tạo được<br/>chương nào từ WAV?"}
    NOCH -->|Có| FALLBACK["Trích audio từ PiP<br/>tạo chương dự phòng<br/>(cần cho tính năng nhảy nhanh)"]
    NOCH -->|Không| RMOK
    FALLBACK --> RMOK{"PiP ready<br/>và có chương?"}
    RMOK -->|Có| RMDONE(["mark_ready: rich_media_jobs.status = ready"])
    RMOK -->|Không| JRETRY
    PFAIL --> JRETRY(["schedule_retry: retry_wait, backoff luỹ thừa;<br/>sau RICH_MEDIA_MAX_ATTEMPTS (8) → failed"])
    PFAIL2 --> JRETRY

    GWCMT --> READY([HR xem lại được])
    COMMITIW --> READY
    RMDONE --> READY
```

Ghi chú về ghi lại STT offline: `api-gateway-audio-assembled` (nhóm consumer của `audio.assembled`)
so sánh transcript offline của file WAV đã ghép với text live bằng `shouldPreferOffline`. Một câu
trả lời nhiều lượt (soft-turn) lưu mỗi lượt một dòng trong `answer_text`, nhưng WAV chỉ chứa lượt
mới nhất, nên chỉ **dòng cuối** được so sánh và thay thế; các dòng trước giữ nguyên. Khi mọi câu
có audio đều đã có quyết định (`withAudio` = `decided`), gateway phát `stt.offline.ready` để
workflow thoát `awaitOfflineSTT` (timer 2 phút là phương án dự phòng).

## 9.11. HR xem lại và xuất báo cáo

```mermaid
flowchart TD
    START([HR mở trang review]) --> LOADH["GET /history/:sessionId"]
    LOADH --> ACC{"Chủ session HOẶC<br/>thành viên tổ chức<br/>của campaign?"}
    ACC -->|Không| EXISTS{"Session<br/>tồn tại?"}
    EXISTS -->|Có| E403(["403 No access to<br/>this interview session"])
    EXISTS -->|Không| E404(["404 Interview session not found"])
    ACC -->|Có| WHO{"Người gọi là<br/>chủ session?"}
    WHO -->|"Có (ứng viên)"| SCRUB["scrubCandidateFeedback:<br/>LOẠI BỎ proctor_signals và integrity"]
    WHO -->|"Không (HR)"| FULL["Giữ nguyên toàn bộ feedback"]
    SCRUB --> RETH
    FULL --> RETH["Trả session + questions[]"]

    RETH --> LOADM["GET /media/sessions/:sessionId<br/>(@Roles recruiter, admin)"]
    LOADM --> MACC{"Chủ session, thành viên tổ chức<br/>hoặc admin nền tảng (có ghi audit)?"}
    MACC -->|Không| E403B(["403 No access to<br/>this session media"])
    MACC -->|Có| GATHER["Truy vấn song song:<br/>interview_media, observable_signals,<br/>session_interrupt_events, technical_media_events,<br/>technical_reports, integrity_reports,<br/>session_media_manifests (revision cao nhất),<br/>proctoring events + sessionCapture,<br/>interview_sentence_chapters, interview_pip_media,<br/>rich_media_jobs (trạng thái render)"]
    GATHER --> PRESIGN["Sinh presigned GET 7200s<br/>cho từng minio_path hợp lệ<br/>(chỉ path bắt đầu s3://interview-platform/)"]
    PRESIGN --> PIPST{"pip_media.status<br/>= ready?"}
    PIPST -->|Có| PIPURL["Sinh pip_playback_url"]
    PIPST -->|Không| NOPIP["pip_playback_url = null"]
    PIPURL --> RETM
    NOPIP --> RETM["Trả gói review<br/>+ disclaimer 'Observable signals only...'"]

    RETM --> AUDIT["GET /reports/:sessionId/audit<br/>(tuỳ chọn)"]
    AUDIT --> TREV["GET /reports/:sessionId/transcript-review<br/>PATCH /reports/:sessionId/transcript/:questionIndex (sửa lời)<br/>POST /reports/:sessionId/re-evaluate (202, chấm lại chạy nền)"]
    TREV --> DECP["Ghi quyết định tuyển dụng (9.18):<br/>GET/PUT /reports/:sessionId/decision"]
    DECP --> PRINT["Bấm Xuất báo cáo:<br/>mở /reports/{sessionId}/print (tab mới)"]
    PRINT --> PLOAD["Tải history, media, transcript-review,<br/>CV analysis/match bằng cookie của HR"]
    PLOAD --> PREADY{"Tải được<br/>history?"}
    PREADY -->|Không| PERR(["Hiện lỗi, không in"])
    PREADY -->|Có| PFONT["Chờ document.fonts.ready"]
    PFONT --> PDIALOG(["window.print():<br/>HR chọn Lưu dưới dạng PDF"])
```

## 9.12. Đẩy sự kiện outbox sang Kafka

```mermaid
flowchart TD
    START([Hẹn giờ chu kỳ<br/>OUTBOX_POLL_INTERVAL_MS = 2000]) --> GUARD{"isPolling đang bật<br/>hoặc còn một lần publish treo (abandonedPublish)?"}
    GUARD -->|Có| SKIP(["Bỏ lượt này<br/>chống chạy chồng lấn"])
    GUARD -->|Không| SETFLAG["isPolling = true"]
    SETFLAG --> CLAIM["claimBatch: một câu UPDATE ... FROM (SELECT ... FOR UPDATE SKIP LOCKED)<br/>WHERE status = 'pending' AND next_attempt_at ≤ NOW()<br/>ORDER BY next_attempt_at, created_at<br/>LIMIT OUTBOX_BATCH_SIZE (20)<br/>gán lease_token, next_attempt_at += lease (OUTBOX_LEASE_SECONDS, mặc định 120s)"]
    CLAIM --> EMPTY{"Có bản ghi?"}
    EMPTY -->|Không| RESET
    EMPTY -->|Có| SEND["producer.send / sendBatch NGOÀI transaction DB<br/>gom theo topic, key = aggregate_id, value = JSON payload,<br/>headers = event_id, event_type, aggregate_type,<br/>aggregate_id, created_at (+ trace context)<br/>timeout OUTBOX_PUBLISH_TIMEOUT_MS (10s)"]
    SEND --> POK{"Thành công?"}
    POK -->|Có| MARK["UPDATE status = 'processed', processed_at = NOW(),<br/>lease_token = NULL (chỉ khi lease_token còn khớp)"]
    POK -->|"Lỗi, nhiều bản ghi, không phải timeout"| ISOLATE["Gửi lại từng bản ghi một<br/>để cô lập bản ghi lỗi"]
    POK -->|"Timeout hoặc chỉ 1 bản ghi"| RETRY["handleFailure: retry_count += 1"]
    ISOLATE --> RETRY
    RETRY --> SC{"event_type = session.created<br/>và retry_count ≥ MAX_RETRY_COUNT (5)?"}
    SC -->|Có| KEEP["Giữ lại: retry_count = 4,<br/>next_attempt_at += 5 phút<br/>(không bao giờ bỏ — đường phục hồi khởi động workflow)"]
    SC -->|Không| MAX{"retry_count ≥ 5?"}
    MAX -->|Có| FAILED["UPDATE status = 'failed'<br/>+ INSERT event_dead_letters<br/>(source = 'api-gateway.outbox')"]
    MAX -->|Không| INCR["UPDATE retry_count, error_message,<br/>next_attempt_at += min(5 phút, 2^retry_count giây)"]
    MARK --> RESET
    KEEP --> RESET
    FAILED --> RESET
    INCR --> RESET["isPolling = false"]
```

Backoff luỹ thừa được ghi vào cột `next_attempt_at`: sau lần lỗi thứ `n` bản ghi chỉ được claim
lại sau `min(5 phút, 2^n)` giây. Cơ chế **lease** (`lease_token` + đẩy `next_attempt_at` ra xa) cùng
`FOR UPDATE SKIP LOCKED` cho phép nhiều instance API Gateway chạy song song mà không publish
trùng; Kafka được gọi ngoài transaction với timeout cứng nên broker sập không giữ kết nối DB hay
khoá hàng. Nếu pod chết giữa chừng, lease hết hạn và pod khác publish lại (at-least-once, consumer
chống trùng theo `event_id`).

## 9.13. Xoá media hết hạn lưu trữ

```mermaid
flowchart TD
    START([Module khởi tạo]) --> EN{"RETENTION_JOB_ENABLED<br/>= 'true' (mặc định true)?"}
    EN -->|Không| DIS(["Ghi log 'Retention job disabled'<br/>không đặt hẹn giờ"])
    EN -->|Có| DELAY["setTimeout 60 giây<br/>(chờ sau khi khởi động)"]
    DELAY --> RUN["purgeExpiredMedia lần đầu"]
    RUN --> INTERVAL["setInterval 24 giờ"]
    INTERVAL --> RUN2["purgeExpiredMedia"]
    RUN2 --> INTERVAL

    RUN --> LOCK{"pg_try_advisory_lock<br/>lấy được?"}
    LOCK -->|Không| OTHER(["Ghi log: đang chạy trên replica khác, bỏ qua"])
    LOCK -->|Có| SEL["SELECT interview_media quá hạn, phân trang keyset (created_at, id):<br/>created_at < NOW() - GREATEST(1, MIN(consents.retention_days) của phiên,<br/>mặc định MEDIA_RETENTION_DAYS = 90) ngày<br/>LIMIT RETENTION_BATCH_SIZE (mặc định 100, tối đa 500)"]
    SEL --> LOOP{"Còn hàng trong lô?"}
    LOOP -->|Có| PREFIX{"minio_path bắt đầu bằng<br/>s3://interview-platform/?"}
    PREFIX -->|Không| SKIPR["Bỏ qua (skipped)"]
    SKIPR --> LOOP
    PREFIX -->|Có| RM["minio.removeObject"]
    RM --> ROK{"Thành công?"}
    ROK -->|Có| DEL["DELETE FROM interview_media<br/>WHERE id AND minio_path<br/>removed += 1"]
    ROK -->|Không| WARN["Ghi cảnh báo, failed += 1<br/>KHÔNG dừng vòng lặp (hàng DB giữ lại, thử lại lần sau)"]
    DEL --> LOOP
    WARN --> LOOP
    LOOP -->|Không| MORE{"Lô đầy và chưa đủ<br/>100 lô mỗi lần chạy?"}
    MORE -->|Có| SEL
    MORE -->|Không| LOG(["Ghi log: removed/scanned, failed, skipped;<br/>nhả advisory lock"])
```

Phạm vi: job này **chỉ** xoá `interview_media` (và đối tượng MinIO tương ứng). Audio câu trả lời
(`users/{userId}/audio/...`) và video PiP **không** nằm trong phạm vi.
Thời hạn giữ được tính **theo từng phiên**: `MIN(consents.retention_days)` của phiên đó (tối thiểu
1 ngày); phiên không có consent dùng biến môi trường `MEDIA_RETENTION_DAYS` (mặc định 90).

## 9.14. Quên và đặt lại mật khẩu

```mermaid
flowchart TD
    START(["POST /auth/forgot-password<br/>{ email }, giới hạn 5 lần / 15 phút theo ip+email"]) --> FIND{"Email có trong users?"}
    FIND -->|Không| R204A(["204 No Content<br/>(không lộ email nào đã đăng ký)"])
    FIND -->|Có| ISSUE["PasswordResetTokenStore.issue:<br/>token dùng một lần trong Redis,<br/>TTL PASSWORD_RESET_TTL_SECONDS (mặc định 3600s)"]
    ISSUE --> SEND{"RESEND_API_KEY có cấu hình<br/>và Resend nhận request?"}
    SEND -->|Không| REVOKE["Thu hồi token vừa phát<br/>ghi log lỗi"] --> R204B(["204 No Content"])
    SEND -->|Có| MAIL["Gửi mail renderPasswordResetMail<br/>link {PUBLIC_APP_URL}/reset-password?token=..."] --> R204C(["204 No Content"])

    MAIL -.-> RESET["POST /auth/reset-password<br/>{ token, password }, giới hạn 10 lần / 15 phút theo ip"]
    RESET --> CONSUME{"consume(token) thu được userId?"}
    CONSUME -->|Không| E400(["400 Invalid or expired reset link"])
    CONSUME -->|Có| HASH["bcrypt.hash password, cost 10<br/>UPDATE users.password_hash"]
    HASH --> REVOKEALL["refreshTokenStore.revokeAll(userId):<br/>đăng xuất mọi phiên đang có"]
    REVOKEALL --> R204D(["204 No Content"])
```

## 9.15. Gửi email mời qua Resend

Sơ đồ dưới đây tổng hợp từ `MailService.sendInvitationEmail`,
`MailOutboxRelay.poll` và `MailDeliveryWorker.handle`. Điểm mấu chốt của thiết kế
là **hai giai đoạn ghi**: giai đoạn HTTP (đồng bộ, nhanh) chỉ chịu trách nhiệm
đưa bản ghi vào `email_deliveries` + `mail_outbox`; giai đoạn vận chuyển (bất
đồng bộ, chịu retry) do worker riêng đảm nhiệm.

```mermaid
flowchart TD
    START(["HR: POST /invites/:id/send<br/>(hoặc POST /mail/bulk-send)"]) --> TX1["BEGIN transaction"]
    TX1 --> FIND["findInviteDetails<br/>SELECT ... FOR SHARE"]
    FIND -->|Không thấy| E404(["404 Invite not found<br/>or access denied"])
    FIND --> SNAP{"campaign_mails<br/>đã gắn?"}
    SNAP -->|Có| USE_SNAP["Dùng content_snapshot<br/>và design_html_snapshot"]
    SNAP -->|Chưa| USE_BODY["Dùng subject/body<br/>từ request DTO"]
    USE_SNAP --> RENDER["Render biến:<br/>{{candidate_name}},<br/>{{interview_url}}, ..."]
    USE_BODY --> RENDER
    RENDER --> IDEM["idempotency_key =<br/>invitation:{invite_id}:SHA-256(subject, text, html)"]
    IDEM --> UPSERT["INSERT email_deliveries<br/>ON CONFLICT (idempotency_key) DO UPDATE:<br/>giữ status nếu QUEUED / PROCESSING / RETRY_WAIT,<br/>ngược lại đặt lại QUEUED"]
    UPSERT --> OUTBOX["INSERT mail_outbox<br/>status=PENDING"]
    OUTBOX --> COMMIT1["COMMIT"]
    COMMIT1 --> RET(["Trả delivery về client"])

    RET -.->|chu kỳ 1s| POLL["MailOutboxRelay.poll:<br/>SELECT ... FOR UPDATE SKIP LOCKED<br/>(status IN (PENDING, FAILED) AND available_at <= NOW())<br/>hoặc ENQUEUED quá 10 phút (job mất)<br/>LIMIT 50"]
    POLL --> MARKENQ["UPDATE mail_outbox<br/>status=ENQUEUED"]
    MARKENQ --> ENQUEUE["producer.enqueue<br/>'mail.delivery'<br/>jobId=mail-delivery:deliveryId"]
    ENQUEUE -->|enqueue lỗi| ENQFAIL["UPDATE mail_outbox status=FAILED<br/>available_at += 5s"]
    ENQUEUE -->|enqueue OK| WORKER["MailDeliveryWorker.handle"]

    WORKER --> CLAIM["UPDATE email_deliveries<br/>status=PROCESSING, attempts+=1<br/>WHERE status IN (QUEUED, RETRY_WAIT)<br/>hoặc PROCESSING quá 5 phút"]
    CLAIM -->|Không claim được| SKIP(["Bỏ qua<br/>(đã có worker khác nhận; đóng outbox ENQUEUED<br/>nếu delivery đã ở trạng thái cuối)"])
    CLAIM -->|Claim OK| HTTP["POST api.resend.com/emails<br/>Idempotency-Key: idempotency_key"]

    HTTP --> RESP{"HTTP status?"}
    RESP -->|2xx| SUCCESS["UPDATE email_deliveries<br/>status=SENT<br/>provider_message_id=...<br/>sent_at=NOW()"]
    SUCCESS --> OUTDONE["UPDATE mail_outbox<br/>status=DONE"]
    RESP -->|429 / 5xx| RETRY["UPDATE email_deliveries<br/>status=RETRY_WAIT<br/>last_error=...<br/>outbox: available_at += min(300, 2^(n+1)*5)s"]
    RETRY --> THROW_RETRY["throw RecordedProviderFailure<br/>→ BullMQ retry"]
    RESP -->|4xx khác| HARD_FAIL["UPDATE email_deliveries<br/>status=FAILED, failed_at=NOW()<br/>outbox: status=DONE"]

    OUTDONE --> DONE(["Kết thúc"])
    HARD_FAIL --> DONE
    THROW_RETRY --> DONE

    WEBHOOK["POST /mail/webhooks/resend"] -.-> W_VERIFY{"HMAC svix-signature hợp lệ<br/>và svix-timestamp trong ±5 phút?"}
    W_VERIFY -->|Không| W401(["400 Invalid Resend webhook signature"])
    W_VERIFY -->|Có| W_INS["INSERT email_webhook_events<br/>ON CONFLICT DO NOTHING"]
    W_INS --> W_MAP{"event_type?"}
    W_MAP -->|email.sent| W_SENT["status=SENT"]
    W_MAP -->|email.delivered| W_DEL["UPDATE email_deliveries<br/>status=DELIVERED"]
    W_MAP -->|email.bounced| W_BOU["status=BOUNCED"]
    W_MAP -->|email.complained| W_COM["status=COMPLAINED"]
```

**Quy tắc giải thích bằng chữ**

- Idempotency có hai lớp độc lập. Lớp Postgres (khoá unique) chống double-click tại
  API. Lớp Resend (`Idempotency-Key` header) chống double-send khi BullMQ retry.
- Backoff retry có trần `LEAST(300, 2^(attempts+1) * 5)` giây: lần 1 = 20s, lần 2 =
  40s, lần 3 = 80s, lần 4 = 160s, lần 5 trở đi = 300s.
- Webhook được ghi vào `email_webhook_events` trước khi xử lý; sự kiện trùng
  (`ON CONFLICT (provider, provider_event_id) DO NOTHING`) không kích hoạt UPDATE
  thứ hai. Webhook đến không theo thứ tự nên trạng thái chỉ được nâng lên (một sự kiện
  kém "cuối" không hạ trạng thái); `DELIVERED` vẫn có thể chuyển sang `BOUNCED` / `COMPLAINED`.
- Container `mail-worker` chạy `MAIL_WORKER_PROCESS=true` (không mở cổng HTTP);
  container `api-gateway` chạy `MAIL_WORKER_PROCESS=false` nhưng bật
  `MAIL_OUTBOX_RELAY_ENABLED=true` để relay outbox → BullMQ.

## 9.16. Soạn email bằng AI và gắn vào chiến dịch

```mermaid
flowchart TD
    START(["HR mở /mail/new hoặc /jobs/:id → tab Mail"]) --> SRC{"Nguồn design?"}
    SRC -->|Hệ thống| SYS_T["Chọn từ system_mail_templates<br/>đã RELEASED"]
    SRC -->|Của tổ chức| ORG_T["Chọn từ mail_custom_templates<br/>hoặc organization_mail_designs"]
    SRC -->|Sinh mới bằng AI| AI_D["POST /mail/ai/design (hạn mức 5 lần / 10 phút mỗi user)<br/>prompt → LLM → sanitize →<br/>organization_mail_designs source=AI_GENERATED"]
    SRC -->|HTML tuỳ ý| RAW["design_html do HR tự soạn"]

    SYS_T --> CONTENT["Soạn subject/body"]
    ORG_T --> CONTENT
    AI_D --> CONTENT
    RAW --> SAN["sanitizeMailDesignHtml"] --> CONTENT

    CONTENT --> AI_C{"Gọi AI cải tiến?"}
    AI_C -->|Có| GEN["POST /mail/ai/content-v2<br/>action ∈ generate/rewrite/shorten/<br/>expand/professional/friendly/<br/>improve_cta/custom"]
    GEN --> QUOTA{"Hạn mức AI còn?<br/>(content: 10 lần / 10 phút mỗi user)"}
    QUOTA -->|Không| E429(["429 đã đạt giới hạn"])
    QUOTA -->|Có| GUARD{"Body AI giữ đủ biến bắt buộc<br/>{{interview_url}}, {{candidate_name}},<br/>{{organization_name}} (nếu bản gốc có)?"}
    GUARD -->|Không| E502(["502 AI could not update this content<br/>(giữ nguyên bản nháp hiện tại)"])
    GUARD -->|Có| ACCEPT["Chấp nhận subject+body AI"]
    ACCEPT --> CONTENT
    AI_C -->|Không| ATTACH["POST /mail/campaigns/:id/mail"]

    CONTENT --> ATTACH
    ATTACH --> SNAP2["INSERT campaign_mails<br/>PK = campaign_id<br/>content_snapshot + design_html_snapshot"]
    SNAP2 --> SAVE_T{"save_as_custom_template?"}
    SAVE_T -->|Có| CT["INSERT mail_custom_templates<br/>scope organization_id"]
    SAVE_T -->|Không| DONE2(["Kết thúc"])
    CT --> DONE2
```

Điểm thiết kế đáng chú ý: mọi tham chiếu tới design/template **chỉ mang tính
truy vết** (`source_design_version_id`, `source_organization_design_id`,
`source_custom_template_id` đều `ON DELETE SET NULL`). Khi HR đính kèm vào
campaign, nội dung được sao chép hoàn toàn vào `campaign_mails`; việc admin
phát hành lại design, hay HR sửa custom template, **không** ảnh hưởng các
campaign đã cấu hình.

## 9.17. Ngắt kết nối khi 3 phút không có đầu vào

Hai bộ đếm độc lập cùng áp một luật: trình duyệt dừng ở đúng 3 phút; server chỉ ra tay sau 3 phút + 45 giây biên cho client không tự dừng được (đóng tab, mất mạng, tab bị làm chậm).

```mermaid
flowchart TD
    START([Phòng phỏng vấn đang active]) --> BR["Trình duyệt: useIdleDisconnect<br/>kiểm tra mỗi 5 giây"]
    BR --> INP{"Có đầu vào?<br/>chuột / phím / cuộn / chạm,<br/>lời nói (STT), câu hỏi mới"}
    INP -->|"Có (AI nói không tính)"| RST["Đặt lại mốc lastInput<br/>và gửi session:input<br/>tối đa 15 giây một lần"]
    RST --> TOUCH["Server: SessionActivityTracker.touchInput<br/>điều tiết 15 giây → UPDATE last_input_at = NOW()<br/>(chỉ phiên interviewing)"]
    TOUCH --> BR
    INP -->|Không| BIDLE{"Đã ≥ 3 phút<br/>(IDLE_DISCONNECT_MS)?"}
    BIDLE -->|Chưa| BR
    BIDLE -->|Có| STOP["Dừng ghi hình và âm thanh,<br/>hiện lớp phủ tạm dừng (lý do idle_timeout)"]
    STOP --> INTR["POST /interviews/sessions/:id/interrupt<br/>reasons = [idle_timeout]"]

    START --> WD["Server: IdleSessionWatchdogService<br/>mỗi 30 giây (IDLE_WATCHDOG_INTERVAL_MS), lô 50"]
    WD --> FIND["findIdleInterviewing: status = interviewing và<br/>COALESCE(last_input_at, last_activity_at, started_at, created_at)<br/>cũ hơn 180 + 45 = 225 giây"]
    FIND --> RECHK{"isIdleInterviewing<br/>(kiểm tra lại từng phiên)?"}
    RECHK -->|"Không (ứng viên vừa nói)"| SKIP(["Bỏ qua phiên"])
    RECHK -->|Có| SINTR["InterviewProctoringService.interruptSession<br/>reasons = [idle_timeout]"]

    INTR --> WARN
    SINTR --> WARN{"Chỉ có lý do nhóm cảnh báo<br/>(isWarningOnly)?"}
    WARN -->|Có| PAUSE["status = paused, ghi session_interrupt_events,<br/>KHÔNG tăng attempt_count, TTS tạm ngưng,<br/>emit session:interrupted"]
    PAUSE --> IDEM(["Idempotent: phiên đã paused thì chỉ ghi thêm lý do"])
    PAUSE --> RESUME["Ứng viên bấm Tiếp tục hoặc mở lại link mời<br/>POST /interviews/sessions/:id/resume<br/>(last_input_at = NOW())"]
    RESUME --> BACK(["Quay lại vòng lặp phỏng vấn (9.7)"])
```

Nếu ứng viên bỏ mặc phiên đã `paused`, `AbandonedSessionReaperService` (mục 9.8) vẫn đóng phiên sau 30 phút.

## 9.18. HR ghi quyết định tuyển dụng

```mermaid
flowchart TD
    START([HR mở /reports/:sessionId]) --> GET["GET /reports/:sessionId/decision<br/>(recruiter, admin)"]
    GET --> GACC{"ReportAccessService.load<br/>operation = decision_review"}
    GACC -->|Không có quyền| E404G(["404 Session not found or forbidden"])
    GACC -->|Có| SHOW["Hiện current + history (≤ 20, mới nhất trước)"]
    SHOW --> PICK["HR chọn shortlist / hold / reject<br/>và nhập ghi chú"]
    PICK --> RJ{"decision = reject<br/>và note ngắn hơn 3 ký tự?"}
    RJ -->|Có| E400A(["400 a rejection needs a reason"])
    RJ -->|Không| NL{"note dài hơn 1000 ký tự<br/>hoặc decision lạ?"}
    NL -->|Có| E400B(["400 Bad Request"])
    NL -->|Không| PUT["PUT /reports/:sessionId/decision<br/>(chỉ recruiter)"]
    PUT --> MEM{"Thành viên tổ chức<br/>và báo cáo sẵn sàng?<br/>(không có đường vòng admin)"}
    MEM -->|Không| E403(["403/404/400 theo assertReportReady"])
    MEM -->|Có| TX["BEGIN: INSERT hr_decisions (chỉ thêm, không ghi đè)<br/>+ INSERT audit_logs hr_decision_set<br/>(chỉ decision_id, không có note) — COMMIT"]
    TX --> RET(["Trả DecisionView, huy hiệu quyết định<br/>cập nhật trên báo cáo và danh sách /reports"])
```

