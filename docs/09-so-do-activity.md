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
    INSPROF2 --> COMMIT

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
    START([POST /auth/refresh]) --> READ["Đọc cookie refresh_token<br/>(không có request body)"]
    READ --> EMPTY{"Có token?"}
    EMPTY -->|Không| CONSUME
    EMPTY -->|Có| CONSUME["RefreshTokenStore.consume:<br/>Redis GETDEL refresh_token:sha256(token)"]
    CONSUME --> FOUND{"Thu được userId?"}
    FOUND -->|Không| CLEAR1["clearAuthCookies:<br/>xoá cả 2 cookie"]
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
không thu được `userId` và bị từ chối.

## 9.3. Tải CV lên và phân tích tự động

```mermaid
flowchart TD
    START([Client cần tải CV]) --> REQ["POST /cv/upload-url<br/>{ filename, file_size }"]
    REQ --> V1{"Đuôi .pdf<br/>và 1 byte ≤ size ≤ 10 MB?"}
    V1 -->|Không| E400(["400 Only PDF files are accepted<br/>hoặc File size must not exceed 10MB"])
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
    FIELDS -->|Không| PERM1["Ghi log lỗi, return<br/>(lỗi vĩnh viễn)"]
    FIELDS -->|Có| SVC{"CVExtractorService<br/>đã cấu hình?"}
    SVC -->|Không| TRANS1["Ném CvUploadHandlerError<br/>(không commit offset)"]
    SVC -->|Có| EXTRACT["Tải PDF từ MinIO<br/>Trích xuất văn bản + cấu trúc"]
    EXTRACT --> OK{"result.success?"}
    OK -->|Không| PERM2["Ghi log lỗi, return<br/>(PDF hỏng = lỗi vĩnh viễn)"]
    OK -->|Có| PROD{"Kafka producer<br/>đã cấu hình?"}
    PROD -->|Không| TRANS2["Ném CvUploadHandlerError"]
    PROD -->|Có| PUB["Phát cv.processed<br/>{ userId, fileId, structuredData }"]

    PUB --> CACHE["Ghi đệm cv_structured_data<br/>ON CONFLICT (file_id) DO UPDATE"]
    CACHE --> ANALYZE["cv_analysis_service.analyze_sync"]
    ANALYZE --> AOK{"Thành công?"}
    AOK -->|Không| FAIL["Phát cv.analysis.failed<br/>{ error, failureReason }"]
    AOK -->|Có| SAVE["Lưu cv_analysis_results<br/>UNIQUE (user_id, file_id, language)"]
    SAVE --> DONE["Phát cv.analysis.completed"]

    PUB --> WFRM["workflow-service-consumer:<br/>cập nhật read model"]
    PUB --> GWCV["api-gateway-cv-consumer:<br/>cập nhật cv_documents"]
```

Điểm thiết kế: handler **phân biệt lỗi nội dung với lỗi hạ tầng**. Lỗi nội dung (payload
thiếu trường, PDF hỏng) được coi là vĩnh viễn và đánh dấu đã xử lý để không retry vô hạn.
Lỗi hạ tầng ném `CvUploadHandlerError` để consumer không commit offset và chờ redeliver.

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
    RECO -->|Có| GETRECO["GET .../questions/recommendations<br/>Tính điểm: tag khớp JD +2,<br/>tag khớp competency +3,<br/>category khớp JD +1"]
    RECO -->|Không| PUTQ
    GETRECO --> PUTQ["PUT /campaigns/:id/questions<br/>(THAY THẾ TOÀN BỘ)"]
    PUTQ --> QV{"status là draft<br/>hoặc published?"}
    QV -->|Không| EQ1(["400 Questions can only be edited<br/>for draft or published campaigns"])
    QV -->|Có| QV2{"Có ít nhất<br/>1 câu hỏi?"}
    QV2 -->|Không| EQ2(["400 At least one question is required"])
    QV2 -->|Có| DELINS["Transaction:<br/>DELETE campaign_questions<br/>+ INSERT danh sách mới"]

    DELINS --> PUB["POST /campaigns/:id/publish<br/>status → published"]
    PUB --> INVITE["POST /invites<br/>{ campaign_id, candidate_id, expires_at? }"]
    INVITE --> IQ{"Campaign có<br/>câu hỏi nào?"}
    IQ -->|Không| EI1(["400 Campaign needs at least one<br/>interview question"])
    IQ -->|Có| SNAP["Đọc campaign_questions<br/>ORDER BY sort_order, created_at<br/>→ dựng questions_snapshot"]
    SNAP --> TOKEN["Sinh token 32 byte base64url<br/>expires_at = now + 7 ngày (nếu không truyền)"]
    TOKEN --> INSINV["INSERT ... SELECT với điều kiện:<br/>cặp campaign-candidate tồn tại<br/>AND người gọi là thành viên tổ chức<br/>AND campaign.status = published"]
    INSINV --> IROW{"Có hàng<br/>được chèn?"}
    IROW -->|Không| EI2(["404 Published campaign candidate<br/>not found or access denied"])
    IROW -->|Có| SETPEND["campaign_candidates.status = PENDING"]
    SETPEND --> RETINV(["201 invite + invite_url = /i/{token}"])
    Note over SETPEND,RETINV: Email mời được xử lý riêng qua module mail (xem §9.15)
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
    CONF --> UPLOADED["status = uploaded → extracting"]
    UPLOADED --> EXTRACT["Trích xuất: email, họ tên, điện thoại,<br/>kỹ năng, structured_preview"]
    EXTRACT --> QUALITY{"Đủ email<br/>và họ tên?"}
    QUALITY -->|Có| READY["status = ready"]
    QUALITY -->|Không| REVIEW["status = needs_review"]
    EXTRACT -->|Lỗi| FAILED["status = failed<br/>ghi error_message"]
    EXTRACT -->|"Trùng ứng viên đã có"| DUP["status = duplicate"]
    READY --> LOOP
    REVIEW --> LOOP
    FAILED --> LOOP
    DUP --> LOOP

    LOOP -->|Không| LIST["GET .../cv-import/items<br/>xem danh sách nháp"]
    LIST --> DECIDE{"Xử lý từng mục"}
    DECIDE -->|Cần sửa| PATCH["PATCH .../cv-import/items/:itemId<br/>sửa email / họ tên / điện thoại"]
    DECIDE -->|Bỏ| DEL["DELETE .../cv-import/items/:itemId"]
    DECIDE -->|Chốt| CONFIRM["POST .../cv-import/items/:itemId/confirm<br/>{ email, full_name, phone? }"]
    PATCH --> DECIDE
    CONFIRM --> CREATE["Tạo candidates (nếu chưa có)<br/>+ tạo cv_documents<br/>+ gán candidate_id, cv_document_id"]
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
    C1 -->|Có| C2{"status ≠ REVOKED?"}
    C2 -->|Không| E410B(["410 Invite has been revoked"])
    C2 -->|Có| C3{"status ≠ COMPLETED?"}
    C3 -->|Không| E410C(["410 Interview is already complete"])
    C3 -->|Có| C4{"Email tài khoản khớp<br/>email ứng viên?"}
    C4 -->|Không| E403A(["403 Authenticated account email<br/>does not match the candidate"])
    C4 -->|Có| C5{"candidates.user_id chưa gán<br/>hoặc trùng người gọi?"}
    C5 -->|Không| E403B(["403 Candidate is linked<br/>to another account"])
    C5 -->|Có| C6{"Campaign có<br/>job_description_id?"}
    C6 -->|Không| E400(["400 Campaign needs a job description<br/>before an interview can start"])
    C6 -->|Có| LINK["UPDATE candidates.user_id = người gọi"]

    LINK --> HASSESS{"invites.session_id<br/>đã có?"}
    HASSESS -->|Không| NEWSESS["INSERT interview_sessions<br/>status=created, started_at=NOW()<br/>+ campaign_id, candidate_id, invite_id<br/>+ INSERT outbox session.created"]
    HASSESS -->|Có| REUSE["Dùng lại session_id<br/>(resume = true)"]
    NEWSESS --> UPINV["UPDATE invites: status=IN_PROGRESS,<br/>session_id, consumed_at=COALESCE(...)"]
    REUSE --> UPINV
    UPINV --> UPCC["UPDATE campaign_candidates<br/>status = IN_PROGRESS"]
    UPCC --> CMT["COMMIT"]

    CMT --> NEWWF{"Vừa tạo<br/>session mới?"}
    NEWWF -->|Có| GRPC["gRPC InitiateWorkflow<br/>(lỗi chỉ ghi log)"]
    NEWWF -->|Không| SCOPED
    GRPC --> SCOPED["Ký JWT phạm vi session (TTL 7200s):<br/>thêm session_id, campaign_id,<br/>candidate_id, invite_id"]
    SCOPED --> SETCK["Controller bóc access_token khỏi body<br/>→ Set-Cookie access_token"]
    SETCK --> RET(["201 { session_id, resume, language }"])

    RET --> CONSENT["POST /consents<br/>{ mic, camera, screen, llm_processing, retention_days }"]
    CONSENT --> DEVICE["Kiểm tra thiết bị:<br/>micro, camera, chia sẻ màn hình"]
    DEVICE --> STARTITV["POST /interviews/sessions/:id/start"]
    STARTITV --> SS{"status là forfeited<br/>hoặc completed?"}
    SS -->|Có| E400B(["400 Session is {status}"])
    SS -->|Không| SETITV["UPDATE status = interviewing<br/>started_at = COALESCE(started_at, NOW())"]
    SETITV --> ENSURE["gRPC InitiateWorkflow lần nữa<br/>(bảo đảm workflow tồn tại)"]
    ENSURE --> ALREADY{"Lỗi khớp<br/>already started/exists?"}
    ALREADY -->|Có| DEBUG["Ghi log debug — trường hợp bình thường"]
    ALREADY -->|Không, lỗi khác| LOGERR["Ghi log error"]
    ALREADY -->|Không lỗi| OK["Workflow đã sẵn sàng"]
    DEBUG --> WS
    LOGERR --> WS
    OK --> WS["Mở WebSocket /interview<br/>→ luồng 9.7"]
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
    BLOCKED -->|Không| CLAIM{"createOrGet<br/>interview_answer_submissions<br/>(submission_id)"}
    CLAIM -->|"Trùng submission_id, payload khác"| E409(["409 submission_id đã dùng<br/>với payload khác"])
    CLAIM -->|"Trùng, cùng payload"| RETQA["Trả interview_qa đã có (idempotent)"]
    CLAIM -->|Mới| UPSERT["Transaction: UPSERT interview_qa<br/>+ ghi hàng relay bền vững<br/>(answer_audio_path dùng COALESCE)"]
    UPSERT --> WAKE["answerSubmissionRelay.wake()<br/>emit session:processing"]
    WAKE --> RELAY2["AnswerSubmissionRelayWorker (poll + lease):<br/>gRPC SubmitAnswer → signal submit_answer<br/>(retry mãi, đóng khi nhận workflow.answer_processed)"]
    RELAY2 --> HEART["Client có thể GET .../submissions/:submissionId<br/>để phục hồi trạng thái"]

    NOANS --> IDOR["sessionId lấy từ client.data<br/>(chống IDOR)"]
    IDOR --> DUPN{"questionIndex<br/>trùng lần trước?"}
    DUPN -->|Có| IGNORE(["Bỏ qua"])
    DUPN -->|Không| SIGEMPTY["gRPC SubmitAnswer<br/>answerText = ''"]
    SIGEMPTY --> HEART

    HEART --> ROUTE["Workflow gọi activity RouteNextTurn"]
    ROUTE --> ACT{"Hành động<br/>sau khi áp trần"}
    ACT -->|encourage| SOFT1["encourageCount++<br/>emit lượt phụ topic=encourage"]
    ACT -->|clarify| SOFT2["clarifyCount++<br/>emit lượt phụ topic=clarify"]
    ACT -->|redirect| SOFT3["consecutiveRedirects++<br/>emit lượt phụ topic=redirect"]
    ACT -->|next| NEXT{"questionIndex ≥<br/>MaxQuestions?"}
    SOFT1 --> TURN
    SOFT2 --> TURN
    SOFT3 --> TURN
    NEXT -->|Không| GEN["Sinh câu hỏi kế tiếp<br/>Reset 3 bộ đếm soft-turn về 0<br/>Ghép câu bridge vào đầu câu hỏi"]
    GEN --> TURN
    NEXT -->|Có| CLOSING["emit lượt topic=closing"]
    CLOSING --> CONCLUDE["Gateway: beginSessionConcluding<br/>khoá micro + TTS chào kết"]
    CONCLUDE --> HANDSHAKE{"Nhận tts:playback_finished<br/>trong fallbackTtlMs?"}
    HANDSHAKE -->|Có| TERM1["emit session:terminated reason=handshake"]
    HANDSHAKE -->|Không| TERM2["emit session:terminated reason=timeout"]
    TERM1 --> UPLOAD["Luồng tải media → 9.9"]
    TERM2 --> UPLOAD
```

## 9.8. Xử lý vi phạm proctoring

```mermaid
flowchart TD
    START([Client phát hiện vi phạm]) --> DETECT{"Loại vi phạm"}
    DETECT -->|Thoát fullscreen| R1["reasons = [fullscreen_exit]"]
    DETECT -->|Chuyển tab| R2["reasons = [tab_switch]"]
    DETECT -->|Mất khuôn mặt| R3["reasons = [face_absent]"]
    DETECT -->|Dừng chia sẻ màn hình| R4["reasons = [screen_share_stop]"]
    R1 --> POST
    R2 --> POST
    R3 --> POST
    R4 --> POST

    POST["POST /interviews/sessions/:id/interrupt<br/>{ reasons[], question_index, client_metadata? }"] --> LOCK["BEGIN + SELECT ... FOR UPDATE"]
    LOCK --> EXIST{"Session của<br/>người gọi?"}
    EXIST -->|Không| E404(["404 Interview session not found"])
    EXIST -->|Có| TERMINAL{"status thuộc completed/forfeited/<br/>awaiting_media/evaluating?"}
    TERMINAL -->|Có| CMT1["COMMIT<br/>trả kết quả hiện tại<br/>KHÔNG tăng attempt_count"]
    TERMINAL -->|Không| PAUSED{"status =<br/>paused?"}

    PAUSED -->|Có| REASSERT["ensureTtsSuspended<br/>(phòng lượt soft-turn muộn)"]
    REASSERT --> LOGONLY["INSERT session_interrupt_events<br/>KHÔNG tăng attempt_count"]
    LOGONLY --> CMT2["COMMIT, trả kết quả"]

    PAUSED -->|Không| INC["attempt_count += 1"]
    INC --> FORF{"attempt_count ≥<br/>max_attempts (3)?"}
    FORF -->|Có| SETF["status = forfeited<br/>forfeited = true"]
    FORF -->|Không| SETP["status = paused<br/>forfeited = false"]
    SETF --> UPD
    SETP --> UPD["UPDATE interview_sessions:<br/>status, attempt_count,<br/>current_question_index,<br/>paused_at = NOW(),<br/>last_interrupt_reason = reasons.join(', ')"]
    UPD --> INSEV["INSERT session_interrupt_events<br/>{ attempt_number, question_index,<br/>reasons[], client_metadata }"]
    INSEV --> INSTECH["INSERT technical_media_events<br/>MỘT BẢN GHI CHO MỖI reason<br/>value_json = { attempt }"]
    INSTECH --> CMT3["COMMIT"]
    CMT3 --> WSE["sendSessionInterrupted:<br/>ensureTtsSuspended (huỷ TTS đang phát,<br/>chốt cờ tạm ngưng)<br/>emit session:interrupted"]

    WSE --> UI{"forfeited?"}
    UI -->|Có| GAMEOVER(["UI: buổi phỏng vấn kết thúc<br/>không thể tiếp tục"])
    UI -->|Không| MODAL["UI: hiện modal 'đã tạm dừng'<br/>hiển thị attempts_remaining"]
    MODAL --> RESUME["POST /interviews/sessions/:id/resume"]
    RESUME --> RLOCK["BEGIN + SELECT ... FOR UPDATE"]
    RLOCK --> RF{"status = forfeited?"}
    RF -->|Có| E403A(["403 Maximum violation attempts<br/>reached. Session forfeited."])
    RF -->|Không| RA{"attempt_count ≥<br/>max_attempts?"}
    RA -->|Có| E403B(["403 No attempts remaining"])
    RA -->|Không| RS{"status?"}
    RS -->|interviewing| IDEM["COMMIT không đổi trạng thái<br/>(idempotent — client có thể đã<br/>tạm dừng cục bộ)"]
    RS -->|paused| SETI["UPDATE status = interviewing<br/>paused_at = NULL"]
    RS -->|Khác| E400(["400 Cannot resume session<br/>with status {status}"])
    IDEM --> CKPT
    SETI --> CKPT["Lấy checkpoint:<br/>completed_qa, current_question_index,<br/>attempts_remaining, interrupt_events"]
    CKPT --> UNSUS["sendSessionResumed:<br/>xoá cờ tạm ngưng TTS<br/>emit session:resumed"]
    UNSUS --> BACK(["Tiếp tục vòng lặp phỏng vấn"])
```

## 9.9. Tải media và chốt manifest

```mermaid
flowchart TD
    START([Buổi phỏng vấn kết thúc]) --> LOOP{"Còn chunk<br/>chưa tải?"}
    LOOP -->|Có| RESERVE["POST /media/sessions/:id/reserve-chunk<br/>{ media_type, question_index,<br/>chunk_index, content_type }"]
    RESERVE --> WACC{"Người gọi là<br/>chủ session?"}
    WACC -->|Không| E403(["403 Only the candidate<br/>can upload session media"])
    WACC -->|Có| GENPATH["Server sinh minio_path:<br/>sessions/{sid}/{type}/q{qi}/chunk-{ci}-{uuid}.webm<br/>INSERT media_upload_reservations status=pending"]
    GENPATH --> SIGN["presignedPutObject 900s"]
    SIGN --> PUTM["Client PUT chunk lên MinIO"]
    PUTM --> VERIFY["POST /media/sessions/:id/verify-chunk<br/>{ reservation_id, byte_size }"]
    VERIFY --> RES{"Reservation<br/>tồn tại?"}
    RES -->|Không| E404(["404 Reservation not found"])
    RES -->|Có| PREFIX{"minio_path bắt đầu bằng<br/>s3://interview-platform/?"}
    PREFIX -->|Không| E400A(["400 Invalid minio path"])
    PREFIX -->|Có| STAT["minio.statObject"]
    STAT --> EXISTS{"Tệp tồn tại<br/>trên MinIO?"}
    EXISTS -->|Không| SETFAIL["status = failed"]
    SETFAIL --> E400B(["400 Chunk not found in storage"])
    EXISTS -->|Có| SETVER["status = verified<br/>byte_size = stat.size<br/>verified_at = NOW()"]
    SETVER --> LOOP

    LOOP -->|Không| FINAL["POST /media/sessions/:id/finalize-manifest<br/>{ chunks[], summary }"]
    FINAL --> READVER["Đọc mọi reservation status=verified<br/>ORDER BY media_type, question_index, chunk_index"]
    READVER --> REV["revision = media_manifest_revision + 1"]
    REV --> BUILD["Dựng manifest JSON:<br/>revision, chunks[], summary, finalized_at"]
    BUILD --> TX["BEGIN"]
    TX --> INSMAN["INSERT session_media_manifests<br/>is_complete = TRUE"]
    INSMAN --> UPSESS["UPDATE interview_sessions:<br/>media_manifest_revision = revision<br/>status = awaiting_media"]
    UPSESS --> INSSEG["INSERT interview_media cho từng chunk<br/>start_ms = chunk_index * 10000<br/>end_ms = (chunk_index+1) * 10000"]
    INSSEG --> CMT["COMMIT"]
    CMT --> OUTBOX["INSERT outbox_events<br/>topic = session.media_ready<br/>(ngoài transaction)"]
    OUTBOX --> RET(["{ revision, chunk_count, is_complete: true }"])
    OUTBOX --> RELAY["OutboxRelayWorker → Kafka"]
    RELAY --> WFSIG["workflow-service:<br/>SignalWorkflow media_ready"]
    RELAY --> RMW["rich-media-worker:<br/>thử lại PiP nếu đang pending"]
```

## 9.10. Chấm điểm sau buổi phỏng vấn và audit hậu kỳ

```mermaid
flowchart TD
    START([Vòng hỏi kết thúc]) --> AWAIT["Workflow: PhaseAwaitingMedia"]
    AWAIT --> MSIG{"Nhận signal media_ready<br/>trong 15 phút?"}
    MSIG -->|Có| OFFLINE
    MSIG -->|Không, hết hạn| TIMEOUT["Ghi cảnh báo, tiếp tục<br/>Media ready timeout"]
    TIMEOUT --> OFFLINE["awaitOfflineSTT:<br/>CheckOfflineReady + chờ signal<br/>stt_offline_ready hoặc timeout 2 phút<br/>→ SyncPendingAnswers (nạp lại text từ interview_qa)"]
    OFFLINE --> EVAL["PhaseEvaluation"]

    EVAL --> HOLISTIC["activity EvaluateSession (ĐƯỜNG CHÍNH)<br/>một lượt 'Evidence Hunter' trên toàn transcript<br/>turns[] kèm expected_concepts<br/>StartToClose 120s, deadline 90s"]
    HOLISTIC --> HOK{"EvaluateSession<br/>thành công?"}
    HOK -->|Có| HRES["Kết quả holistic:<br/>overall_score, performance_rating, summary_text,<br/>strengths, areas_for_improvement, recommendations,<br/>coverage[] (covered|vague|missing),<br/>per_question[] → Evaluations"]
    HRES --> BUILDSC

    HOK -->|"Không (dự phòng)"| FANOUT["Với MỖI PendingAnswer:<br/>activity EvaluateAnswer SONG SONG"]
    FANOUT --> LLMEVAL["gRPC EvaluateAnswer (deadline 90s)<br/>run_evaluation_loop: nháp → phê bình → chỉnh sửa"]
    LLMEVAL --> COLLECT["Thu kết quả tuần tự"]
    COLLECT --> EVALERR{"Có activity<br/>nào lỗi?"}
    EVALERR -->|Có| PERR["PhaseError<br/>phát workflow.step_failed<br/>trả FinalPhase = error"]
    EVALERR -->|Không| GENSUM["activity GenerateSessionSummary<br/>với danh sách QuestionAndAnswer"]
    GENSUM --> RATING{"performance_rating<br/>hợp lệ?"}
    RATING -->|Không| DERIVE["Suy ra từ overall_score:<br/>≥8.5 excellent · ≥7.0 good<br/>≥5.0 average · ≥3.0 needs improvement<br/>còn lại poor"]
    RATING -->|Có| BUILDSC
    DERIVE --> BUILDSC["PhaseSummary → PhaseCompleted<br/>Dựng ScoreEntry[]:<br/>questionIndex qua questionIndexForID<br/>(bỏ qua lượt greeting/encourage/<br/>clarify/redirect/acknowledge)"]
    BUILDSC --> EMITSC["activity EmitSessionCompleted<br/>→ Kafka session.completed"]
    EMITSC --> EMITERR{"Phát lỗi?"}
    EMITERR -->|Có| LOGONLY["Ghi log — workflow vẫn coi là hoàn thành"]
    EMITERR -->|Không| FANIN

    LOGONLY --> FANIN["=== 3 consumer nhận song song ==="]

    FANIN --> GW["api-gateway-session-completed"]
    GW --> GWTX["BEGIN transaction"]
    GWTX --> UPSESS["UPDATE interview_sessions:<br/>status=completed, completed_at,<br/>overall_score, duration_seconds, summary"]
    UPSESS --> QALOOP["Với mỗi scoreEntry:<br/>UPDATE interview_qa theo (session_id, question_index)<br/>COALESCE(NULLIF($,''), cột_cũ) cho text<br/>COALESCE cho answer_summary/fit/semantic_match"]
    QALOOP --> ROWS{"rowCount = 0?"}
    ROWS -->|Có| INSQA["INSERT hàng mới"]
    ROWS -->|Không| SYNC
    INSQA --> SYNC["UPDATE invites status=COMPLETED<br/>(nếu đang IN_PROGRESS)<br/>UPDATE campaign_candidates status=COMPLETED"]
    SYNC --> GWCMT["COMMIT"]

    FANIN --> IW["ai-service-integrity-audit"]
    IW --> EXPECT["Tính expected_audio từ payload:<br/>len(scores) hoặc total_questions/<br/>totalQuestions/question_count"]
    EXPECT --> SCHEMA["_ensure_integrity_schema (idempotent)"]
    SCHEMA --> LATCH["wait_for_session_artifacts<br/>latch backoff luỹ thừa<br/>chờ audio + cadence lượt cuối"]
    LATCH --> AGG["Tổng hợp 3 nhóm:<br/>vision (MAX cho bộ đếm luỹ tích)<br/>cadence (từ interview_qa.feedback.proctor_signals)<br/>voice (WAV từ MinIO)"]
    AGG --> NAUD{"Số tệp audio<br/>≥ 2?"}
    NAUD -->|Không| SKIP1["voice.status =<br/>SKIPPED_INSUFFICIENT_AUDIO"]
    NAUD -->|Có| BASE["Chọn baseline: greeting / q-0 / 0.wav /<br/>question_index=0; bỏ tệp < 30720 byte;<br/>dự phòng: tệp đủ lớn có mtime sớm nhất"]
    BASE --> BOK{"Có baseline<br/>hợp lệ?"}
    BOK -->|Không| SKIP2["voice.status =<br/>SKIPPED_NO_VALID_BASELINE"]
    BOK -->|Có| ECAPA["VoiceprintAuditor.verify_session_integrity<br/>ECAPA ONNX, ngưỡng 0.72"]
    SKIP1 --> SCORE
    SKIP2 --> SCORE
    ECAPA --> SCORE["build_integrity_report<br/>→ final_trust_score, integrity_tag"]
    SCORE --> UPSERTIR["UPSERT integrity_reports<br/>ON CONFLICT (session_id)"]
    UPSERTIR --> IWCMT{"UPSERT<br/>thành công?"}
    IWCMT -->|Có| COMMITIW["Commit offset Kafka"]
    IWCMT -->|Không| NOCOMMIT["KHÔNG commit → retry"]

    FANIN --> RM["ai-service-rich-media-lowprio"]
    RM --> TOPIC{"Topic là<br/>session.media_ready?"}
    TOPIC -->|Có| NOWAIT["wait_for_media = false<br/>(chunk chắc chắn đã có)"]
    TOPIC -->|Không| DOWAIT["wait_for_media = true"]
    NOWAIT --> QAAUD
    DOWAIT --> WAITM["_wait_for_media_chunks<br/>8s × 1.5 mỗi lần, tối đa 8 lần, trần 30s"]
    WAITM --> QAAUD["Tải WAV câu trả lời từ MinIO<br/>ensure_pcm_wav_16k<br/>compute_question_timeline_offsets"]
    QAAUD --> CHAP["build_chapters_for_qa<br/>Whisper mức từ, model base, CPU 1 thread"]
    CHAP --> WRCH["_replace_chapters:<br/>DELETE rồi INSERT ... ON CONFLICT DO UPDATE"]
    WRCH --> PIPD["Tải chunk screen + video từ MinIO"]
    PIPD --> HASCH{"Có chunk nào?"}
    HASCH -->|"Không, từ session.completed"| PEND["interview_pip_media status=pending<br/>Ném MediaPendingError<br/>NHƯNG VẪN COMMIT offset"]
    HASCH -->|"Không, từ media_ready"| PFAIL["status=failed"]
    HASCH -->|Có| STITCH["stitch_pip_from_chunks (FFmpeg)"]
    STITCH --> SOK{"Ghép thành công?"}
    SOK -->|Không| PFAIL2["status=failed<br/>ffmpeg PiP stitch failed"]
    SOK -->|Có| UPPIP["Upload sessions/{sid}/pip/interview-pip.mp4<br/>probe_duration_ms<br/>UPSERT status=ready"]
    UPPIP --> NOCH{"Không tạo được<br/>chương nào từ WAV?"}
    NOCH -->|Có| FALLBACK["Trích audio từ PiP<br/>tạo chương dự phòng<br/>(cần cho tính năng nhảy nhanh)"]
    NOCH -->|Không| RMDONE(["Hoàn tất"])
    FALLBACK --> RMDONE

    GWCMT --> READY([HR xem lại được])
    COMMITIW --> READY
    RMDONE --> READY
```

## 9.11. HR xem lại và xuất báo cáo PDF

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
    LOADM --> MACC{"Chủ session HOẶC<br/>thành viên tổ chức?"}
    MACC -->|Không| E403B(["403 No access to<br/>this session media"])
    MACC -->|Có| GATHER["Truy vấn song song:<br/>interview_media, observable_signals,<br/>session_interrupt_events, technical_media_events,<br/>technical_reports, integrity_reports,<br/>session_media_manifests (revision cao nhất),<br/>interview_sentence_chapters, interview_pip_media"]
    GATHER --> PRESIGN["Sinh presigned GET 900s<br/>cho từng minio_path hợp lệ<br/>(chỉ path bắt đầu s3://interview-platform/)"]
    PRESIGN --> PIPST{"pip_media.status<br/>= ready?"}
    PIPST -->|Có| PIPURL["Sinh pip_playback_url"]
    PIPST -->|Không| NOPIP["pip_playback_url = null"]
    PIPURL --> RETM
    NOPIP --> RETM["Trả gói review<br/>+ disclaimer 'Observable signals only...'"]

    RETM --> AUDIT["GET /reports/:sessionId/audit<br/>(tuỳ chọn)"]
    AUDIT --> PDF["GET /reports/export/:sessionId/pdf"]
    PDF --> HRACC{"Tồn tại chuỗi<br/>interview_sessions → campaigns<br/>→ organization_members?"}
    HRACC -->|Không| E404B(["404 Session not found or forbidden<br/>(ứng viên KHÔNG xuất được PDF)"])
    HRACC -->|Có| QUEUE["runWithPdfQueueTimeout<br/>pLimit(2), chờ tối đa 120s"]
    QUEUE --> BROWSER{"Cần tái tạo<br/>trình duyệt?"}
    BROWSER -->|"exportCount ≥ 50<br/>hoặc rảnh > 1 giờ"| RECYCLE["Đóng và mở lại Puppeteer"]
    BROWSER -->|Không| REUSE["Dùng lại instance"]
    RECYCLE --> PAGE
    REUSE --> PAGE["browser.newPage()"]
    PAGE --> AUTH["setExtraHTTPHeaders Authorization<br/>+ evaluateOnNewDocument ghi token vào<br/>sessionStorage TRƯỚC mọi script trang"]
    AUTH --> GOTO["page.goto<br/>{PDF_FRONTEND_URL}/internal/pdf-template/{sessionId}<br/>?printAuth={token}<br/>waitUntil=domcontentloaded, timeout 60s"]
    GOTO --> WAITSEL["waitForSelector #report-ready-to-print<br/>timeout 60s"]
    WAITSEL --> RENDER["page.pdf A4, printBackground,<br/>lề 20px mỗi phía"]
    RENDER --> CLOSEP["page.close() trong finally"]
    CLOSEP --> UPLOAD["putObject interview-reports/{sessionId}/report.pdf<br/>Content-Type: application/pdf"]
    UPLOAD --> SIGNPDF["presignedGetObject 900s"]
    SIGNPDF --> RETPDF(["{ download_url, minio_path }"])
```

## 9.12. Đẩy sự kiện outbox sang Kafka

```mermaid
flowchart TD
    START([Hẹn giờ chu kỳ<br/>OUTBOX_POLL_INTERVAL_MS = 2000]) --> GUARD{"isPolling<br/>đang bật?"}
    GUARD -->|Có| SKIP(["Bỏ lượt này<br/>chống chạy chồng lấn"])
    GUARD -->|Không| SETFLAG["isPolling = true"]
    SETFLAG --> CONN{"Lấy được<br/>kết nối DB?"}
    CONN -->|Không| LOGC["Ghi log lỗi"] --> RESET
    CONN -->|Có| TX["BEGIN"]
    TX --> SEL["SELECT ... FROM outbox_events<br/>WHERE status = 'pending'<br/>AND (retry_count = 0 OR<br/>created_at ≤ NOW() - INTERVAL '1 second'<br/>* POWER(2, retry_count))<br/>ORDER BY created_at ASC<br/>LIMIT 20<br/>FOR UPDATE SKIP LOCKED"]
    SEL --> EMPTY{"Có bản ghi?"}
    EMPTY -->|Không| CMT1["COMMIT"] --> RESET
    EMPTY -->|Có| LOOP["Với mỗi sự kiện"]
    LOOP --> PUB["producer.send:<br/>key = aggregate_id<br/>value = JSON payload<br/>headers = event_id, event_type,<br/>aggregate_type, aggregate_id, created_at"]
    PUB --> POK{"Thành công?"}
    POK -->|Có| MARK["UPDATE status = 'processed'<br/>processed_at = NOW()"]
    POK -->|Không| RETRY["retry_count += 1"]
    RETRY --> MAX{"retry_count ≥<br/>MAX_RETRY_COUNT (5)?"}
    MAX -->|Có| FAILED["UPDATE status = 'failed'<br/>ghi error_message<br/>Log warn: permanently failed"]
    MAX -->|Không| INCR["UPDATE retry_count, error_message<br/>Log warn: retry n/5"]
    MARK --> MORE{"Còn sự kiện?"}
    FAILED --> MORE
    INCR --> MORE
    MORE -->|Có| LOOP
    MORE -->|Không| CMT2["COMMIT"]
    CMT2 --> RESET["isPolling = false<br/>client.release()"]
    TX -.->|"Lỗi bất kỳ"| RB["ROLLBACK<br/>Ghi log 'Outbox relay poll failed'"] --> RESET
```

Backoff luỹ thừa được thực hiện **ngay trong câu truy vấn SQL** thay vì trong mã ứng dụng:
điều kiện `created_at <= NOW() - INTERVAL '1 second' * POWER(2, retry_count)` khiến bản
ghi đã thất bại `n` lần chỉ được chọn lại sau `2^n` giây. `FOR UPDATE SKIP LOCKED` cho
phép nhiều instance API Gateway chạy song song mà không xử lý trùng.

## 9.13. Xoá media hết hạn lưu trữ

```mermaid
flowchart TD
    START([Module khởi tạo]) --> EN{"RETENTION_JOB_ENABLED<br/>= 'true'?"}
    EN -->|Không| DIS(["Ghi log 'Retention job disabled'<br/>không đặt hẹn giờ"])
    EN -->|Có| DELAY["setTimeout 60 giây<br/>(chờ sau khi khởi động)"]
    DELAY --> RUN["purgeExpiredMedia lần đầu"]
    RUN --> INTERVAL["setInterval 24 giờ"]
    INTERVAL --> RUN2["purgeExpiredMedia"]
    RUN2 --> INTERVAL

    RUN --> DEL["DELETE FROM interview_media<br/>WHERE created_at < NOW() - MEDIA_RETENTION_DAYS days<br/>RETURNING minio_path"]
    DEL --> LOOP{"Còn minio_path?"}
    LOOP -->|Có| PREFIX{"Bắt đầu bằng<br/>s3://interview-platform/?"}
    PREFIX -->|Không| LOOP
    PREFIX -->|Có| RM["minio.removeObject"]
    RM --> ROK{"Thành công?"}
    ROK -->|Có| INC["removed += 1"]
    ROK -->|Không| WARN["Ghi cảnh báo<br/>KHÔNG dừng vòng lặp"]
    INC --> LOOP
    WARN --> LOOP
    LOOP -->|Không| LOG(["Ghi log: n hàng DB, m đối tượng MinIO"])
```

Phạm vi: job này **chỉ** xoá `interview_media`. Audio câu trả lời
(`users/{userId}/audio/...`), video PiP, và báo cáo PDF **không** nằm trong phạm vi.
Cột `consents.retention_days` tồn tại nhưng job dùng biến môi trường toàn cục
`MEDIA_RETENTION_DAYS` (mặc định 90) thay vì giá trị theo từng session.

## 9.15. Gửi email mời qua Resend

Sơ đồ dưới đây tổng hợp từ `MailService.sendInvitationEmail`,
`MailOutboxRelay.poll` và `MailDeliveryWorker.handle`. Điểm mấu chốt của thiết kế
là **hai giai đoạn ghi**: giai đoạn HTTP (đồng bộ, nhanh) chỉ chịu trách nhiệm
đưa bản ghi vào `email_deliveries` + `mail_outbox`; giai đoạn vận chuyển (bất
đồng bộ, chịu retry) do worker riêng đảm nhiệm.

```mermaid
flowchart TD
    START(["HR: POST /invites/:token/send-email"]) --> TX1["BEGIN transaction"]
    TX1 --> FIND["findInviteDetails<br/>SELECT ... FOR SHARE"]
    FIND -->|Không thấy| E404(["404 Invite not found<br/>or access denied"])
    FIND --> SNAP{"campaign_mails<br/>đã gắn?"}
    SNAP -->|Có| USE_SNAP["Dùng content_snapshot<br/>và design_html_snapshot"]
    SNAP -->|Chưa| USE_BODY["Dùng subject/body<br/>từ request DTO"]
    USE_SNAP --> RENDER["Render biến:<br/>{{candidate_name}},<br/>{{interview_url}}, ..."]
    USE_BODY --> RENDER
    RENDER --> IDEM["idempotency_key =<br/>SHA-256(invite_id, subject, body, html)"]
    IDEM --> UPSERT["INSERT email_deliveries<br/>ON CONFLICT (idempotency_key) DO UPDATE<br/>status=QUEUED"]
    UPSERT --> OUTBOX["INSERT mail_outbox<br/>status=PENDING"]
    OUTBOX --> COMMIT1["COMMIT"]
    COMMIT1 --> RET(["Trả delivery về client"])

    RET -.->|chu kỳ 1s| POLL["MailOutboxRelay.poll:<br/>SELECT ... FOR UPDATE SKIP LOCKED<br/>status IN (PENDING, FAILED)<br/>AND available_at <= NOW()<br/>LIMIT 50"]
    POLL --> MARKENQ["UPDATE mail_outbox<br/>status=ENQUEUED"]
    MARKENQ --> ENQUEUE["producer.enqueue<br/>'mail.delivery'<br/>jobId=mail-delivery:deliveryId"]
    ENQUEUE -->|enqueue lỗi| ENQFAIL["UPDATE mail_outbox status=FAILED<br/>available_at += 5s"]
    ENQUEUE -->|enqueue OK| WORKER["MailDeliveryWorker.handle"]

    WORKER --> CLAIM["UPDATE email_deliveries<br/>status=PROCESSING, attempts+=1<br/>WHERE status IN (QUEUED, RETRY_WAIT)"]
    CLAIM -->|Không claim được| SKIP(["Bỏ qua<br/>(đã có worker khác nhận)"])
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

    WEBHOOK["POST /mail/webhooks/resend"] -.-> W_VERIFY{"HMAC<br/>svix-signature<br/>hợp lệ?"}
    W_VERIFY -->|Không| W401(["401 Unauthorized"])
    W_VERIFY -->|Có| W_INS["INSERT email_webhook_events<br/>ON CONFLICT DO NOTHING"]
    W_INS --> W_MAP{"event_type?"}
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
  thứ hai.
- Container `mail-worker` chạy `MAIL_WORKER_PROCESS=true` (không mở cổng HTTP);
  container `api-gateway` chạy `MAIL_WORKER_PROCESS=false` nhưng bật
  `MAIL_OUTBOX_RELAY_ENABLED=true` để relay outbox → BullMQ.

## 9.16. Soạn email bằng AI và gắn vào chiến dịch

```mermaid
flowchart TD
    START(["HR mở /mail/new hoặc /jobs/:id → tab Mail"]) --> SRC{"Nguồn design?"}
    SRC -->|Hệ thống| SYS_T["Chọn từ system_mail_templates<br/>đã RELEASED"]
    SRC -->|Của tổ chức| ORG_T["Chọn từ mail_custom_templates<br/>hoặc organization_mail_designs"]
    SRC -->|Sinh mới bằng AI| AI_D["POST /mail/ai/design<br/>prompt → LLM → sanitize →<br/>organization_mail_designs source=AI_GENERATED"]
    SRC -->|HTML tuỳ ý| RAW["design_html do HR tự soạn"]

    SYS_T --> CONTENT["Soạn subject/body"]
    ORG_T --> CONTENT
    AI_D --> CONTENT
    RAW --> SAN["sanitizeMailDesignHtml"] --> CONTENT

    CONTENT --> AI_C{"Gọi AI cải tiến?"}
    AI_C -->|Có| GEN["POST /mail/ai/content-v2<br/>action ∈ generate/rewrite/shorten/<br/>expand/professional/friendly/<br/>improve_cta/custom"]
    GEN --> GUARD{"Subject AI giữ đủ<br/>biến bắt buộc?"}
    GUARD -->|Không| FALLBACK["Bỏ subject AI,<br/>giữ subject gốc"]
    GUARD -->|Có| ACCEPT["Chấp nhận subject+body AI"]
    FALLBACK --> ACCEPT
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

