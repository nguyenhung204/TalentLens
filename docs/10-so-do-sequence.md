# 10. Sơ đồ Sequence

> *Chương này trình bày các sơ đồ tuần tự (sequence diagram) mô tả thứ tự tương tác
> giữa các thành phần trong hệ thống, với tên phương thức, endpoint, signal và topic
> đúng như trong mã nguồn. Sơ đồ sequence là công cụ phân tích phù hợp nhất khi cần
> hiểu rõ trách nhiệm của từng thành phần trong một giao dịch phân tán — đặc biệt ở
> các luồng xuyên nhiều service như gửi mail qua Resend, hay phỏng vấn realtime xuyên
> WebSocket–gRPC–Temporal.*

Các sơ đồ tuần tự dưới đây thể hiện thứ tự tương tác thực tế giữa các thành phần, bao gồm
tên phương thức, tên endpoint, tên signal và tên topic đúng như trong mã nguồn.

## 10.1. Đăng nhập và phục hồi phiên

```mermaid
sequenceDiagram
    autonumber
    actor U as Người dùng
    participant FE as frontend
    participant GW as api-gateway<br/>AuthController
    participant AS as AuthService
    participant JS as JwtService
    participant RS as RefreshTokenStore
    participant PG as PostgreSQL
    participant RD as Redis

    U->>FE: Nhập email + mật khẩu
    FE->>GW: POST /auth/login { email, password }
    GW->>AS: login(email, password)
    AS->>PG: SELECT id, email, password_hash, roles<br/>FROM users WHERE email = $1
    PG-->>AS: hàng người dùng
    AS->>AS: bcrypt.compare(password, password_hash)

    alt Sai email hoặc sai mật khẩu
        AS-->>GW: UnauthorizedException
        GW-->>FE: 401 Invalid credentials
    else Đúng
        AS->>PG: linkCandidateByEmail(userId, email)<br/>(nếu có role candidate, chạy nền, lỗi bị bỏ qua)
        AS->>AS: issueSession(user)
        AS->>JS: sign({ sub, email, roles })
        JS-->>AS: JWT RS256 (exp = now + 900s)
        AS->>RS: issue(userId)
        RS->>RS: crypto.randomBytes(64).toString('hex')
        RS->>RD: SET refresh_token:sha256(token) = userId EX 604800
        RD-->>RS: OK
        RS-->>AS: raw token
        AS-->>GW: { tokens, user }
        GW->>GW: setAccessTokenCookie(res, token, accessTtlSeconds)
        GW->>GW: setRefreshTokenCookie(res, token, refreshTtlSeconds)
        GW-->>FE: 200 { user }<br/>Set-Cookie access_token (path /, httpOnly)<br/>Set-Cookie refresh_token (path /auth, httpOnly)
    end

    Note over FE: Tải lại trang — không đọc được token (httpOnly)
    FE->>GW: GET /auth/me (cookie tự gắn)
    GW->>GW: JwtAuthGuard → JwtStrategy<br/>extractAccessTokenFromCookie
    GW-->>FE: 200 { user: { id, email, roles } }
```

## 10.2. Luân chuyển refresh token

```mermaid
sequenceDiagram
    autonumber
    participant FE as frontend
    participant GW as api-gateway<br/>AuthController
    participant AS as AuthService
    participant RS as RefreshTokenStore
    participant RD as Redis
    participant PG as PostgreSQL

    Note over FE: Access token hết hạn (401)
    FE->>GW: POST /auth/refresh<br/>(không body, cookie refresh_token tự gắn)
    GW->>GW: assertTrustedCookieOrigin(req)<br/>(khi COOKIE_SAMESITE = none: Origin/Referer phải thuộc allowlist CORS,<br/>sai → 403 Untrusted Origin for cookie auth)
    GW->>GW: readCookie(req, REFRESH_TOKEN_COOKIE)
    GW->>AS: refreshAccessToken(token)
    AS->>RS: consume(token)
    RS->>RD: GETDEL refresh_token:sha256(token)

    alt Token không tồn tại / đã dùng / hết hạn
        RD-->>RS: nil
        RS->>RD: GET refresh_token_consumed:sha256(token) (tombstone)
        opt Có tombstone — token đã xoay bị phát lại
            RS->>RD: revokeAll(userId): xoá mọi refresh_token của user
        end
        RS-->>AS: null
        AS-->>GW: UnauthorizedException
        GW->>GW: clearAuthCookies(res)
        GW-->>FE: 401 Invalid or expired refresh token<br/>Set-Cookie xoá cả 2
    else Token hợp lệ
        RD-->>RS: userId (đồng thời xoá khoá)
        RS->>RD: SET refresh_token_consumed:sha256(token) = userId|ts<br/>EX ttl (tombstone phát hiện dùng lại)
        RS-->>AS: userId
        AS->>PG: SELECT id, email, roles FROM users WHERE id = $1
        alt Không thấy user
            PG-->>AS: rỗng
            AS-->>GW: UnauthorizedException User not found
            GW->>GW: clearAuthCookies(res)
            GW-->>FE: 401
        else Thấy user
            PG-->>AS: hàng người dùng
            AS->>AS: issueSession(user)
            AS->>RS: issue(userId) → token MỚI
            RS->>RD: SET refresh_token:sha256(newToken) EX 604800
            AS-->>GW: { tokens, user }
            GW-->>FE: 200 { user } + 2 cookie mới
        end
    end
```

`GETDEL` là lệnh nguyên tử, nên hai request refresh đồng thời với cùng token chỉ có đúng
một request thành công. Token đã xoay còn để lại tombstone; nếu bị xuất trình lại thì toàn bộ
refresh token của user bị thu hồi (không có khoảng ân hạn, vì frontend đã tuần tự hoá refresh
giữa các tab bằng Web Lock).

## 10.3. Tải CV lên và phân tích tự động

```mermaid
sequenceDiagram
    autonumber
    actor U as Ứng viên
    participant FE as frontend
    participant GW as api-gateway
    participant MN as MinIO
    participant PG as PostgreSQL
    participant RW as OutboxRelayWorker
    participant K as Kafka
    participant AI as ai-service
    participant LLM as OpenAI API

    U->>FE: Chọn tệp CV (PDF)
    FE->>GW: POST /cv/upload-url { filename, file_size }
    GW->>GW: Validate .pdf + 1 byte ≤ size ≤ 10 MB
    GW->>MN: presignedPutObject
    MN-->>GW: signed URL
    GW-->>FE: { upload_url, file_id }
    FE->>MN: PUT tệp (trực tiếp)
    MN-->>FE: 200

    FE->>GW: POST /cv/confirm-upload { file_id, file_size, original_filename }
    GW->>PG: BEGIN
    GW->>PG: INSERT cv_documents (processing_status='pending')
    GW->>PG: INSERT outbox_events (topic='cv.uploaded')
    GW->>PG: COMMIT
    GW-->>FE: 201 bản ghi cv_documents

    RW->>PG: SELECT ... FOR UPDATE SKIP LOCKED (chu kỳ 2s)
    PG-->>RW: sự kiện pending
    RW->>K: publish cv.uploaded (header event_id)
    RW->>PG: UPDATE status='processed'

    K->>AI: cv.uploaded (group ai-service-consumer)
    AI->>AI: IdempotentStore.contains(event_id)?
    AI->>MN: Tải PDF
    MN-->>AI: bytes
    AI->>AI: CVExtractorService.extract<br/>(pdfplumber / PyMuPDF / OCR)
    AI->>K: publish cv.processed { userId, fileId, structuredData }
    AI->>AI: idempotent_store.mark_processed + commit offset

    K->>AI: cv.processed (cùng group, handler phân tích)
    AI->>PG: INSERT cv_structured_data<br/>ON CONFLICT (file_id) DO UPDATE
    AI->>AI: CVAnalysisService.analyze_sync
    AI->>LLM: chat completions (nhiều analyzer)
    LLM-->>AI: JSON kết quả
    AI->>PG: INSERT cv_analysis_results<br/>UNIQUE (user_id, file_id, language)
    AI->>K: publish cv.analysis.completed
    opt CV gắn với JD của chiến dịch
        AI->>LLM: analyze_by_jd_text_sync (tự đối sánh)
        AI->>PG: INSERT cv_jd_match_results + vá hr_briefing.fit_score
        AI->>K: publish cv.jd_match.completed (source = campaign_auto)
    end

    K->>GW: cv.processed (group api-gateway-cv-consumer)
    GW->>PG: UPDATE cv_documents (structured_data, processing_status)
    GW->>PG: UPDATE cv_import_items (nếu CV thuộc luồng nhập theo lô):<br/>status ready / needs_review / duplicate

    FE->>GW: GET /cv/{fileId}/analysis?language=vi
    GW->>PG: SELECT analysis_data WHERE file_id, user_id, language
    alt Có kết quả đúng ngôn ngữ
        PG-->>GW: analysis_data
        GW-->>FE: 200 { data, actualLanguage: 'vi', isFallback: false }
    else Chỉ có ngôn ngữ khác
        GW->>PG: SELECT ... language = 'en'
        PG-->>GW: analysis_data
        GW-->>FE: 200 { data, actualLanguage: 'en', isFallback: true }
    else Không có
        GW-->>FE: 404 Analysis has not been performed
    end
```

## 10.4. Đối sánh CV với JD

```mermaid
sequenceDiagram
    autonumber
    actor HR as HR
    participant GW as api-gateway<br/>CvAnalysisService
    participant PG as PostgreSQL
    participant K as Kafka
    participant AI as ai-service
    participant V2 as CVAnalysisServiceV2
    participant LLM as OpenAI API

    HR->>GW: POST /cv/{fileId}/match/by-jd { jdText }
    GW->>PG: SELECT user_id FROM cv_documents WHERE id = $1
    alt Không tìm thấy
        GW-->>HR: 404 CV document not found
    else user_id khác người gọi
        GW-->>HR: 403 You do not have permission to access this CV document.
    else Hợp lệ
        GW->>PG: BEGIN
        GW->>PG: INSERT outbox_events<br/>topic='cv.jd_match.requested'<br/>payload { userId, fileId, mode:'by_jd_text', jdText, language }
        GW->>PG: COMMIT
        GW-->>HR: 200 { message, mode, jdTextLength }<br/>(emit cv.analysis.progress qua socket /events)
    end

    Note over GW,K: OutboxRelayWorker đẩy sang Kafka
    K->>AI: cv.jd_match.requested (group ai-service-consumer)
    AI->>PG: SELECT structured_data FROM cv_structured_data WHERE file_id = %s

    alt Không có structured_data
        AI->>AI: Ghi log lỗi, return
    else mode = 'by_title'
        AI->>K: publish cv.jd_match.failed<br/>"Mode 'by_title' has been removed"
    else mode = 'by_jd_text' nhưng thiếu jdText
        AI->>AI: Ghi log lỗi, return
    else Hợp lệ
        AI->>V2: analyze_by_jd_text_sync(structured_data, jd_text, language)
        V2->>LLM: chat completions
        LLM-->>V2: kết quả đối sánh
        V2-->>AI: result (overall_score, skills_score, level_match, ...)
        AI->>PG: INSERT cv_jd_match_results<br/>ON CONFLICT (file_id, user_id) DO UPDATE
        AI->>K: publish cv.jd_match.completed<br/>{ overallMatchScore, skillsMatchScore,<br/>levelMatch, detectedLevel }
    end

    Note over HR,GW: Khi CV đã gắn chiến dịch: POST /cv/{fileId}/match/campaign<br/>dùng JD lưu sẵn của chiến dịch (không cần dán lại JD)
    HR->>GW: GET /cv/{fileId}/match
    GW->>PG: SELECT match_result ORDER BY created_at DESC LIMIT 1
    GW-->>HR: 200 match_result (hoặc null)
```

## 10.5. Phát hành thư mời và ứng viên nhận thư mời

```mermaid
sequenceDiagram
    autonumber
    actor HR as HR
    actor C as Ứng viên
    participant GW as api-gateway<br/>InvitesService
    participant PG as PostgreSQL
    participant WF as workflow-service
    participant TM as Temporal

    HR->>GW: POST /invites (hoặc /invites/prepare)<br/>{ campaign_id, candidate_id, expires_at? }
    GW->>PG: SELECT c.status, c.expires_at FROM campaigns c<br/>JOIN organization_members (người gọi)
    alt Không thấy campaign / không thuộc tổ chức
        GW-->>HR: 404 Campaign not found or access denied
    else status ≠ published
        GW-->>HR: 400 Campaign must be published before generating invites
    else Campaign đã hết hạn
        GW-->>HR: 410 Campaign has expired
    else Đã có invite PENDING còn hạn cho cặp này
        GW-->>HR: invite hiện có + invite_url (idempotent)
    else
        GW->>PG: SELECT campaign_questions<br/>ORDER BY sort_order, created_at
        alt Không có câu hỏi
            GW-->>HR: 400 Campaign needs at least one interview question<br/>before generating invites
        else Có câu hỏi
            GW->>GW: Dựng questions_snapshot<br/>Sinh token 32 byte base64url<br/>expires_at = min(expires_at truyền vào hoặc now + 7 ngày,<br/>campaigns.expires_at)
            GW->>PG: INSERT invites ... SELECT<br/>WHERE campaign_candidates tồn tại<br/>AND organization_members khớp người gọi<br/>AND campaigns.status = 'published' AND chưa hết hạn
            alt Không có hàng nào chèn
                GW-->>HR: 404 Published campaign candidate not found or access denied
            else Chèn thành công
                GW->>PG: UPDATE campaign_candidates SET status='PENDING'
                Note over GW: Email mời được xử lý riêng qua<br/>module mail (xem §10.16)
                GW-->>HR: 201 invite + invite_url = /i/{token}
            end
        end
    end

    Note over HR,C: HR gửi link thủ công, hoặc kích hoạt gửi email<br/>tự động qua module mail (§10.16)

    C->>GW: GET /invites/verify/{token} (@Public)
    GW->>PG: UPDATE invites SET status='EXPIRED'<br/>WHERE expires_at ≤ NOW() AND status IN (PENDING, IN_PROGRESS)
    GW->>PG: SELECT invites JOIN campaigns JOIN organizations JOIN candidates
    GW->>GW: maskEmail(email)
    GW-->>C: 200 { status, campaign_title, organization_name,<br/>screen_recording, candidate_email_hint,<br/>requires_auth: true, expires_at, language }

    C->>GW: POST /auth/login (nếu chưa đăng nhập)
    C->>GW: POST /invites/{token}/claim
    GW->>PG: BEGIN
    GW->>PG: SELECT ... FOR UPDATE OF i, candidate, cc
    GW->>GW: Kiểm tra: hạn dùng → REVOKED → EXPIRED → COMPLETED<br/>→ khớp email → khớp user_id → có job_description_id
    GW->>PG: UPDATE candidates SET user_id = người gọi

    alt invites.session_id chưa có hoặc phiên cũ là system_failed
        GW->>PG: INSERT interview_sessions<br/>status='created', started_at=NOW()<br/>campaign_id, candidate_id, invite_id
        GW->>PG: INSERT outbox_events topic='session.created'
    else Đã có session
        GW->>GW: resume = true
    end

    GW->>PG: UPDATE invites SET status='IN_PROGRESS',<br/>session_id, consumed_at=COALESCE(consumed_at, NOW())
    GW->>PG: UPDATE campaign_candidates SET status='IN_PROGRESS'
    GW->>PG: COMMIT

    opt Mọi lần claim (session mới hoặc resume)
        GW->>WF: gRPC InitiateWorkflow<br/>{ sessionId, userId, jdId, cvId,<br/>languagePreference, hasCv }
        WF->>PG: CountPrescribedQuestions(sessionId)<br/>(ưu tiên invites.questions_snapshot,<br/>dự phòng campaign_questions)
        PG-->>WF: n
        WF->>TM: ExecuteWorkflow InterviewWorkflow<br/>ID = interview-{sessionId}<br/>TaskQueue = interview-workflows<br/>MaxQuestions = n
        TM-->>WF: WorkflowExecution
        WF-->>GW: { workflowId, status: 'initiated' }
        alt gRPC lỗi
            GW-->>C: 503 Interview engine is temporarily unavailable<br/>(outbox session.created sẽ thử lại)
        end
    end

    GW->>GW: Ký JWT phạm vi session (TTL 7200s)<br/>Controller bóc access_token khỏi body
    GW-->>C: 201 { session_id, resume, language,<br/>has_consent, consent_accepted_at }<br/>Set-Cookie access_token
```

## 10.6. Bắt đầu buổi phỏng vấn và lượt chào

```mermaid
sequenceDiagram
    autonumber
    actor C as Ứng viên
    participant FE as frontend
    participant GW as api-gateway
    participant RG as RealtimeGateway
    participant WF as workflow-service
    participant TM as Temporal
    participant AI as ai-service
    participant K as Kafka

    C->>FE: Đồng ý quyền + kiểm tra thiết bị
    FE->>GW: POST /consents { session_id, mic, camera,<br/>screen, llm_processing, retention_days }
    GW-->>FE: 201

    FE->>GW: POST /interviews/sessions/{id}/start
    GW->>GW: assertSessionOwner + hasValidConsent<br/>(thiếu consent → 403 Consent required before starting interview)
    alt status = interviewing
        GW-->>FE: 200 session (idempotent)
    else status thuộc created / system_failed
        GW->>PG: UPDATE status='starting'<br/>(LIVE_SESSION_CAPACITY > 0: đếm chỗ và chuyển trạng thái<br/>nguyên tử, hết chỗ → 503 CAPACITY_FULL)
    else status khác starting
        GW-->>FE: 400 Cannot start session in {status}
    end
    GW->>WF: gRPC InitiateWorkflow (bảo đảm workflow tồn tại)
    alt Lỗi khớp already started/exists
        WF-->>GW: lỗi
        GW->>GW: Ghi log debug — trường hợp bình thường
    else Lỗi khác
        GW-->>FE: 503 Interview engine is temporarily unavailable
    end
    GW->>PG: confirmInterviewStarted: status='interviewing'
    GW-->>FE: 200 session đã cập nhật

    FE->>RG: WebSocket connect /interview<br/>(cookie access_token tự gắn)
    RG->>RG: extractToken: cookie → auth.token<br/>→ query.token → Bearer header
    RG->>RG: jwtService.verify
    RG->>RG: join room user:{userId}
    RG-->>FE: emit stream:status { status: 'connected' }

    FE->>RG: emit session:join { sessionId }
    RG->>GW: sessionQuery.getSession(sessionId)
    RG->>RG: Kiểm tra session.user_id === userId
    RG->>RG: client.data.sessionId = sessionId<br/>join room session:{sessionId}
    RG->>GW: sttHotwordsService.getSttHotwordsForSession
    GW-->>RG: hotwords (tối đa 12 thuật ngữ kỹ thuật)

    C->>FE: Bấm Start (mở khoá autoplay audio)
    FE->>RG: emit session:joined { sessionId }
    RG->>WF: gRPC NotifyCandidateEvent { eventType: 'joined' }
    WF->>TM: SignalWorkflow candidate_event { eventType: 'joined' }

    Note over TM: waitForCandidateEvent('joined')<br/>timeout CandidateJoinedTimeout = 2 phút
    TM->>WF: Activity task GenerateQuestion (isGreeting = true, index 0)
    WF->>WF: HydrateSessionContext (JD, CV, câu hỏi)
    WF->>AI: gRPC GenerateQuestion<br/>metadata x-language-preference, x-has-cv,<br/>x-interview-phase, x-conversation-history
    AI->>AI: llm_service.generate_greeting
    AI-->>WF: QuestionResponse (topic='greeting')
    WF->>TM: Activity result

    TM->>WF: Activity task EmitQuestionGenerated
    WF->>K: publish workflow.question_generated<br/>{ sessionId, userId, questionId, questionText,<br/>topic: 'greeting', languagePreference }

    K->>RG: workflow.question_generated<br/>(group api-gateway-workflow-events)
    RG->>RG: cacheSessionQuestion (để phát lại nếu client join muộn)
    RG-->>FE: emit session:question { questionText, questionId, topic }
    RG->>AI: gRPC GenerateTTS { text, voiceId, sessionId }
    RG->>RG: flowController.pauseInactivityDetection()
    loop Từng chunk WAV
        AI-->>RG: AudioChunk
        RG-->>FE: emit audio:response (binary)
        Note over RG: Log [slo] tts_first_byte ở chunk đầu
    end
    AI-->>RG: stream end
    RG->>RG: resumeInactivityDetection()
    RG-->>FE: emit stream:status { status: 'connected' }

    FE->>C: Phát lời chào
    C->>FE: Bấm "Tôi đã sẵn sàng"
    FE->>RG: emit session:ready
    RG->>AI: cancelTTS(sessionId) — barge-in
    RG->>WF: gRPC NotifyCandidateEvent { eventType: 'ready' }
    WF->>TM: SignalWorkflow candidate_event { eventType: 'ready' }

    Note over TM: waitForCandidateEvent('ready')<br/>timeout CandidateReadyTimeout = 5 phút
    TM->>WF: Activity GenerateQuestion (index 1, isGreeting = false)
    Note over WF,AI: Nếu có câu hỏi HR prescribed<br/>→ trả trực tiếp, KHÔNG gọi LLM<br/>questionId = hr-q-{index}
```

## 10.7. Một lượt hội thoại đầy đủ

```mermaid
sequenceDiagram
    autonumber
    actor C as Ứng viên
    participant FE as frontend
    participant RG as RealtimeGateway
    participant FC as AudioFlowController
    participant SM as AudioStreamManager
    participant AI as ai-service<br/>StreamAudio
    participant MN as MinIO
    participant GW as api-gateway<br/>InterviewService
    participant WF as workflow-service
    participant TM as Temporal
    participant K as Kafka

    Note over FE: Đã nhận session:question, TTS phát xong
    C->>FE: Nói câu trả lời
    loop Từng chunk audio
        FE->>RG: emit audio:chunk (binary)
        RG->>FC: handleChunk(buffer)
        alt Trạng thái WAIT
            FC->>FC: Đệm trong bộ nhớ
            RG-->>FE: emit stream:status { buffering }
            opt Đệm tràn
                FC->>RG: onDataLoss(droppedBytes)
                RG-->>FE: emit stream:data_loss
            end
        else Trạng thái READY
            FC->>SM: onForward(chunk)
            SM->>AI: gRPC StreamAudio ← AudioChunk<br/>metadata x-language-preference, x-stt-hotwords
        end
    end

    AI->>AI: PyAV giải mã WebM → PCM 16kHz
    AI->>AI: Silero VAD ONNX: xác định vùng nói
    AI->>AI: Cổng năng lượng: RMS ≥ infer_min_rms (350)<br/>VAD prob ≥ infer_min_vad_prob (0.75)
    AI-->>SM: AudioResult { flow_control: READY }
    SM->>RG: onFlowControl(READY)

    loop Mỗi partial_interval_seconds (0.9s GPU)
        AI->>AI: whisper.cpp greedy (beam=1) trên cửa sổ partial (tối đa 6s cuối)
        AI-->>SM: AudioResult { transcription: partial }
        SM->>RG: onTranscriptPartial(text)
        RG-->>FE: emit transcript:partial { text, isFinal: false }
    end

    Note over AI: Im lặng ≥ trailing_silence_seconds (1.5s)<br/>hoặc đạt max_utterance_seconds (16s)
    AI->>AI: whisper.cpp beam search thật (stt.beam_size=5) trên toàn phát ngôn<br/>Cổng giải mã: no_speech_threshold (0.72), entropy (2.2),<br/>logprob (-1.0: chỉ loại khi audio im lặng, ngược lại giữ text<br/>và đánh dấu lowConfidence), compression_ratio (2.4) và<br/>low_confidence_logprob (-0.8) chỉ đánh dấu lowConfidence
    AI-->>SM: AudioResult { transcription: final }
    SM->>RG: onTranscriptFinal(text)
    RG->>RG: evaluateTranscriptFinal (cổng gộp/chống trùng)
    RG-->>FE: emit transcript:final { text, isFinal: true }

    AI->>AI: cadence.py: analyze_speech_cadence(language)<br/>(ngưỡng WPM đọc kịch bản nhân 1.4 cho tiếng Việt,<br/>CADENCE_VI_WPM_FACTOR)
    AI->>MN: put_object users/{userId}/audio/{sessionId}/{questionId}.wav<br/>(lượt phụ: .../{questionId}/{turnId}.wav,<br/>retry 3 lần backoff luỹ thừa)
    AI->>K: publish audio.assembled<br/>{ session_id, question_id, minio_path,<br/>duration_ms, file_size_bytes, cadence }
    AI-->>SM: AudioResult { assembly }
    SM->>RG: onAudioAssembled
    RG->>RG: shouldEmitAudioAssembled (chống trùng)
    RG-->>FE: emit audio:assembled { sessionId, minioPath }

    K->>GW: audio.assembled (group api-gateway-audio-assembled)
    GW->>GW: Bỏ qua nếu questionId là 'greeting' hoặc kết thúc '-closing'
    GW->>GW: Khớp interview_qa theo thứ tự:<br/>1. UUID = interview_qa.id<br/>2. Số nguyên = question_index<br/>3. hr-q-{N} = question_index N<br/>4. Hàng đầu tiên có answer_audio_path IS NULL
    GW->>GW: UPDATE answer_audio_path<br/>+ ghi cadence vào feedback.proctor_signals.cadence<br/>+ feedback.stt (độ tin cậy STT)
    opt Event có offlineTranscript
        GW->>GW: shouldPreferOffline so với DÒNG CUỐI của answer_text<br/>(câu trả lời nhiều lượt: các dòng trước giữ nguyên)<br/>→ thay dòng cuối bằng bản offline, hoặc giữ live
        GW->>K: publish stt.offline.ready khi mọi câu có audio<br/>đều đã có quyết định
    end

    FE->>GW: POST /interviews/answers<br/>{ session_id, question_index, question_id,<br/>submission_id, question_text, answer_text,<br/>answer_audio_path?, answer_duration_ms? }
    GW->>GW: Chặn nếu status thuộc completed/forfeited/<br/>paused/awaiting_media/evaluating/system_failed
    GW->>PG: BEGIN + khoá session (FOR UPDATE), kiểm tra lại status<br/>createOrGet interview_answer_submissions (submission_id, payload_hash)<br/>COMMIT (bền vững, đúng-một-lần) — KHÔNG ghi interview_qa ở bước này<br/>(trùng id + khác payload → 409 submission_id was already used...)
    GW->>GW: answerSubmissionRelay.wake()
    GW-->>FE: emit session:processing { sessionId }
    GW-->>FE: 201 { submission_id, status: 'pending' | 'accepted' }
    Note over GW,TM: AnswerSubmissionRelayWorker (poll 500ms + lease)
    GW->>WF: gRPC SubmitAnswer { sessionId, questionId,<br/>submissionId, answerText, answerAudioPath, answerDurationMs }
    WF->>TM: SignalWorkflow submit_answer
    WF-->>GW: { acknowledged: true, nextAction: 'evaluation' }

    TM->>TM: Selector nhận signal submit_answer
    TM->>TM: claimAnswerSubmission: turn_id = ActiveTurnID, đúng câu hỏi hiện tại,<br/>submission_id chưa xử lý (sai → receipt STALE_TURN / duplicate, dừng)
    opt Voice-intent fast path (repeat / hold)
        TM->>TM: matchVoiceIntent(answerText): KHÔNG gọi LLM, KHÔNG chấm điểm<br/>phát lượt topic=meta (đọc lại câu hỏi / trấn an 30s), dừng
    end
    TM->>TM: Thêm vào ConversationHistory (role: candidate)
    TM->>WF: Activity RouteNextTurn
    WF->>WF: Short-circuit: nếu ConsecutiveRedirects ≥ 1<br/>→ trả next + redirectBarrierSpoken (KHÔNG gọi LLM)
    WF->>WF: Thang im lặng: nếu answerText rỗng → resolveSilenceEscalation<br/>(encourage lần 1, encourage lần 2 gợi ý "repeat the question",<br/>đủ 2 lần → next), KHÔNG gọi LLM
    WF->>WF: PrepareRouteContext: keyword hoá JD/CV<br/>(nếu context budget + canary khớp)
    WF->>AI: gRPC RouteNextTurn<br/>{ answerText, conversationHistory, expectedConcepts,<br/>previousTopics, followUpDepth, encourageCount,<br/>clarifyCount, consecutiveRedirectCount }
    AI->>AI: execute_route_next_turn<br/>forced tool-calling 7 tool (encourage, clarify,<br/>redirect, move_next_question, follow_up, confirm, meta)
    AI-->>WF: { action, spoken_text, reason,<br/>overlap_hits, follow_up, relevance, missing_concepts }
    WF->>WF: Validate action, áp overlap_hits (AppendCrossAnswer)
    WF-->>TM: RouteNextTurnResult

    TM->>TM: applyRouteCaps(...) + applyRouteRelevanceGuard<br/>(clarify/follow_up/confirm → next nếu relevance < 0.60<br/>và câu có rubric) + follow-up gate<br/>(meta: tối đa 3 mỗi câu hỏi, quá thì next)
    TM->>TM: recordPendingAnswer (chỉ khi answerText khác rỗng và action ≠ meta)

    alt action = next và còn câu hỏi
        TM->>TM: Reset bộ đếm soft-turn (encourage, clarify, redirect,<br/>meta, repeat/hold, follow-up) = 0
        TM->>WF: Activity GenerateQuestion (index + 1)
        WF-->>TM: QuestionRecord
        TM->>TM: prependAcknowledge(spoken, questionText)<br/>→ một lượt TTS duy nhất
        TM->>WF: Activity EmitQuestionGenerated
        WF->>K: publish workflow.question_generated
    else action ∈ {encourage, clarify, redirect, follow_up, confirm, meta}
        TM->>TM: Tăng bộ đếm tương ứng
        TM->>WF: Activity EmitQuestionGenerated<br/>questionId = {qid}-{action}-{count}<br/>topic = action
        WF->>K: publish workflow.question_generated
    else action = next nhưng đã đạt MaxQuestions
        TM->>WF: Activity EmitQuestionGenerated<br/>questionId = {qid}-closing, topic = 'closing'
        WF->>K: publish workflow.question_generated
        TM->>TM: questioningDone = true
    end

    WF->>K: publish workflow.answer_processed<br/>{ submissionId, turnId, status, appliedAction }
    K->>GW: workflow.answer_processed (group api-gateway-workflow-events)
    GW->>PG: recordWorkflowReceipt, nếu accepted và không phải repeat/hold/meta:<br/>UPSERT interview_qa + gắn qa_id vào interview_answer_submissions
    GW-->>FE: emit session:turn_processed<br/>{ submissionId, turnId, status, appliedAction }

    K->>RG: workflow.question_generated
    Note over RG: Nếu topic='closing' → beginSessionConcluding<br/>Ngược lại → emit session:question + TTS
```

## 10.8. Xử lý vi phạm proctoring

```mermaid
sequenceDiagram
    autonumber
    actor C as Ứng viên
    participant FE as frontend
    participant GW as api-gateway<br/>InterviewProctoringService
    participant PG as PostgreSQL
    participant RG as RealtimeGateway
    participant SM as AudioStreamManager
    participant WF as workflow-service

    Note over FE: MediaPipe / visibilitychange / fullscreenchange<br/>phát hiện vi phạm
    FE->>GW: POST /interviews/sessions/{id}/interrupt<br/>{ reasons: ['fullscreen_exit'], question_index, client_metadata }
    GW->>PG: BEGIN
    GW->>PG: SELECT * FROM interview_sessions<br/>WHERE id AND user_id FOR UPDATE
    PG-->>GW: hàng đã khoá

    alt status thuộc completed/forfeited/awaiting_media/evaluating/system_failed
        GW->>PG: COMMIT
        GW-->>FE: 200 kết quả hiện tại (KHÔNG tăng attempt)
    else status = paused
        GW->>RG: ensureTtsSuspended(sessionId)
        RG->>SM: cancelTTS(sessionId)
        GW->>PG: INSERT session_interrupt_events (KHÔNG tăng attempt)
        GW->>PG: COMMIT
        GW-->>FE: 200 kết quả hiện tại
    else Vi phạm mới
        GW->>GW: attemptCount += 1, TRỪ KHI mọi reason thuộc nhóm cảnh báo<br/>(fullscreen_exit, camera_stopped, looking_away, face_not_detected)<br/>forfeited = có reason nghiêm trọng (tab_hidden, page_hide)<br/>VÀ attemptCount ≥ max_attempts (3)<br/>status = forfeited ? 'forfeited' : 'paused'
        GW->>PG: UPDATE interview_sessions<br/>status, attempt_count, current_question_index,<br/>paused_at = NOW(), last_interrupt_reason
        GW->>PG: INSERT session_interrupt_events<br/>{ attempt_number, question_index, reasons[], client_metadata }
        loop Với mỗi reason
            GW->>PG: INSERT technical_media_events<br/>{ event_type: reason, value_json: { attempt } }
        end
        GW->>PG: COMMIT
        opt forfeited
            GW->>WF: gRPC NotifySessionForfeited<br/>(workflow kết thúc, không chấm điểm)
        end
        GW->>RG: sendSessionInterrupted(userId, payload)
        RG->>RG: ttsSuspendedSessions.add(sessionId)
        RG->>SM: cancelTTS(sessionId)
        RG-->>FE: emit session:interrupted<br/>{ status, attemptCount, maxAttempts,<br/>attemptsRemaining, forfeited, reasons, questionIndex }
        GW-->>FE: 200 InterruptResult
    end

    Note over FE: Hiện modal "đã tạm dừng"
    C->>FE: Bấm "Tiếp tục"
    FE->>GW: POST /interviews/sessions/{id}/resume
    GW->>PG: BEGIN + SELECT ... FOR UPDATE

    alt Không có consent hợp lệ
        GW-->>FE: 403 Consent required before resuming interview
    else status = forfeited
        GW-->>FE: 403 Maximum violation attempts reached. Session forfeited.
    else attempt_count ≥ max_attempts
        GW-->>FE: 403 No attempts remaining. Session cannot be resumed.
    else status = interviewing
        GW->>PG: COMMIT (idempotent, không đổi trạng thái)
    else status = paused
        GW->>PG: UPDATE status='interviewing', paused_at=NULL
        GW->>PG: COMMIT
    else Trạng thái khác
        GW-->>FE: 400 Cannot resume session with status {status}
    end

    GW->>PG: getCheckpoint: completed_qa,<br/>current_question_index, attempts_remaining,<br/>interrupt_events (20 mới nhất), consent
    GW->>RG: sendSessionResumed(userId, payload)
    RG->>RG: ttsSuspendedSessions.delete(sessionId)
    RG-->>FE: emit session:resumed<br/>{ currentQuestionIndex, attemptsRemaining }
    GW-->>FE: 200 SessionCheckpoint
```

Ngoài luồng chủ động của client, `AbandonedSessionReaperService` (chu kỳ 5 phút,
`ABANDONED_SESSION_REAP_INTERVAL_MS`) đóng các phiên bị bỏ dở: `paused` quá 30 phút hoặc
`interviewing` quá thời lượng tối đa + 30 phút (lý do `abandoned_timeout`).

## 10.9. Kết thúc buổi phỏng vấn (bắt tay TTS)

```mermaid
sequenceDiagram
    autonumber
    actor C as Ứng viên
    participant FE as frontend
    participant GW as api-gateway<br/>InterviewService
    participant RG as RealtimeGateway
    participant SCC as SessionConcludingCoordinator
    participant AI as ai-service
    participant WF as workflow-service
    participant TM as Temporal

    C->>FE: Bấm "Kết thúc phỏng vấn"
    FE->>GW: POST /interviews/sessions/{id}/end
    GW->>GW: assertSessionOwner
    alt status thuộc completed/forfeited/evaluating/system_failed
        GW-->>FE: 204 (return sớm, idempotent)
    else
        GW->>GW: Chọn closingText theo language_preference<br/>words = số từ<br/>estimatedTtsDurationMs = max(2500, words * 420)<br/>fallbackTtlMs = estimated + 3000
        GW->>RG: beginSessionConcluding(userId, sessionId,<br/>closingText, fallbackTtlMs, language)
        RG->>SCC: begin(...)
        SCC-->>FE: emit session:concluding<br/>{ sessionId, message, fallbackTtlMs }
        SCC->>RG: requestTTS(userId, sessionId, closingText, voiceId)
        RG->>AI: gRPC GenerateTTS
        loop Từng chunk WAV
            AI-->>RG: AudioChunk
            RG-->>FE: emit audio:response
        end
        GW->>WF: gRPC NotifyCandidateEvent { eventType: 'end' }
        WF->>TM: SignalWorkflow workflow_command { command: 'end' }
        TM->>TM: questioningDone = true
        GW-->>FE: 204
    end

    FE->>C: Phát câu chào kết
    alt Client báo phát xong trong fallbackTtlMs
        FE->>RG: emit tts:playback_finished { sessionId }
        RG->>RG: assertSessionOwner (chống IDOR)
        RG->>SCC: finalize(sessionId, 'handshake')
    else Hết fallbackTtlMs
        SCC->>SCC: finalize(sessionId, 'timeout')
    end

    SCC->>RG: onFinalize(userId, sessionId, reason)
    RG->>RG: noAnswerIndexBySession.delete(sessionId)
    RG->>AI: audioStreamManager.endStream(sessionId)
    RG-->>FE: emit session:terminated { sessionId, reason }

    FE->>GW: POST /interviews/sessions/{id}/awaiting-media
    GW->>GW: UPDATE status = 'awaiting_media'
    GW-->>FE: 204
    Note over FE: Chuyển sang luồng tải media (10.10)
```

## 10.10. Tải media và chốt manifest

```mermaid
sequenceDiagram
    autonumber
    participant FE as frontend
    participant GW as api-gateway<br/>MediaService
    participant PG as PostgreSQL
    participant MN as MinIO
    participant K as Kafka
    participant WF as workflow-service
    participant TM as Temporal

    loop Với mỗi chunk (video / screen / audio / proctor_snapshot)
        FE->>GW: POST /media/sessions/{id}/reserve-chunk<br/>{ media_type, question_index, chunk_index, content_type }
        GW->>GW: assertSessionWriteAccess<br/>(CHỈ interview_sessions.user_id)
        GW->>GW: Server sinh objectName theo content_type khai báo:<br/>sessions/{sid}/{type}/q{qi}/chunk-{ci}-{uuid}.{webm|mp4}<br/>(proctor_snapshot: sessions/{sid}/proctor/q{qi}/snapshot-{ci}-{uuid}.jpg,<br/>có giới hạn số ảnh mỗi phiên)
        GW->>PG: INSERT media_upload_reservations (status='pending')
        GW->>MN: presignedPutObject (900s)
        MN-->>GW: signed URL
        GW-->>FE: { reservation_id, upload_url, minio_path, expires_in_seconds: 900 }

        FE->>MN: PUT chunk (trực tiếp)
        MN-->>FE: 200

        FE->>GW: POST /media/sessions/{id}/verify-chunk<br/>{ reservation_id, byte_size }
        GW->>PG: SELECT * FROM media_upload_reservations<br/>WHERE id AND session_id
        GW->>GW: Kiểm tra tiền tố s3://interview-platform/
        GW->>MN: verifyUploadedObject: statObject + chính sách upload<br/>(≤ 64 MB mỗi chunk, content-type khớp lúc reserve)
        alt Đạt chính sách
            MN-->>GW: stat (size)
            GW->>PG: UPDATE status='verified', byte_size, verified_at
            GW-->>FE: { verified: true, byte_size }
        else Thiếu tệp / quá cỡ / sai content-type
            GW->>PG: UPDATE status='failed' (tệp sai kiểu bị xoá)
            GW-->>FE: 400 bị từ chối
        end
    end

    FE->>GW: POST /media/sessions/{id}/finalize-manifest<br/>{ summary }
    GW->>PG: BEGIN
    GW->>PG: SELECT media_manifest_revision FROM interview_sessions FOR UPDATE
    GW->>PG: SELECT media_upload_reservations (trừ proctor_snapshot)<br/>ORDER BY media_type, question_index, chunk_index
    alt Không có chunk video/screen verified, hoặc còn chunk pending
        GW-->>FE: 400 No verified camera or screen media /<br/>Media uploads are still pending
    else Hợp lệ
        GW->>GW: revision = current + 1<br/>Dựng manifest JSON từ các chunk verified
        GW->>PG: INSERT session_media_manifests (is_complete=TRUE)
        GW->>PG: UPDATE interview_sessions<br/>media_manifest_revision, status='awaiting_media'<br/>(giữ nguyên nếu đã ở trạng thái cuối)
        GW->>PG: markCampaignCompleted<br/>(invites / campaign_candidates → COMPLETED)
        loop Với mỗi chunk verified
            GW->>PG: UPSERT interview_media<br/>start_ms = chunk_index * 10000 (tạm, rich-media ffprobe ghi đè)<br/>end_ms = (chunk_index+1) * 10000
        end
        GW->>PG: UPSERT rich_media_jobs (status='pending')
        GW->>PG: INSERT outbox_events topic='session.media_ready'<br/>(cùng transaction)
        GW->>PG: COMMIT
        GW-->>FE: { revision, chunk_count, is_complete: true }
    end

    Note over PG,K: OutboxRelayWorker đẩy sang Kafka
    K->>WF: session.media_ready (group workflow-service-consumer)
    WF->>WF: Parse MediaReadyPayload<br/>(thử phẳng, lỗi thì thử dạng bao)
    WF->>TM: SignalWorkflow "media_ready" { revision }
    TM->>TM: mediaReceived = true → thoát PhaseAwaitingMedia
```

## 10.11. Chấm điểm theo lô và tóm tắt

```mermaid
sequenceDiagram
    autonumber
    participant TM as Temporal
    participant WF as workflow-service<br/>InterviewActivities
    participant PG as PostgreSQL
    participant AI as ai-service
    participant LLM as LLM API
    participant K as Kafka
    participant GW as api-gateway<br/>SessionCompletionService

    alt Phiên bị forfeited
        TM-->>TM: WorkflowResult { FinalPhase: completed }<br/>không chấm điểm, không phát session.completed
    end
    Note over TM: PhaseAwaitingMedia — chờ signal media_ready<br/>(từ session.media_ready) hoặc timeout 15 phút
    TM->>WF: Activity CheckOfflineReady
    Note over TM: awaitOfflineSTT — chờ signal stt_offline_ready<br/>(từ stt.offline.ready), poll 30s, timeout 2 phút
    TM->>WF: Activity SyncPendingAnswers (nạp lại text từ interview_qa)
    TM->>TM: PhaseEvaluation

    TM->>WF: Activity EvaluateSession (Evidence Hunter tổng thể)<br/>StartToClose 120s, deadline gRPC 110s
    WF->>AI: gRPC EvaluateSession { turns[] kèm expected_concepts }
    AI->>LLM: generate_json (một lượt trên toàn transcript)
    LLM-->>AI: kết quả holistic
    AI-->>WF: SessionEvaluationResponse<br/>{ overall_score, performance_rating, summary_text,<br/>strengths, areas_for_improvement, recommendations,<br/>coverage[] (covered|vague|missing), per_question[] }
    WF-->>TM: SessionEvaluationResult

    alt EvaluateSession lỗi (đường dự phòng)
        par Chạy song song cho mỗi PendingAnswer
            TM->>WF: Activity EvaluateAnswer (deadline 110s)
            WF->>AI: gRPC EvaluateAnswer
            AI->>LLM: generate_json + run_evaluation_loop (phê bình → chỉnh sửa)
            LLM-->>AI: đánh giá
            AI-->>WF: EvaluationResponse
            WF-->>TM: EvaluationRecord
        end
        alt Có activity lỗi
            TM->>WF: Activity EmitWorkflowStepFailed
            WF->>K: publish workflow.step_failed
            TM-->>TM: WorkflowResult { FinalPhase: error }
        else
            TM->>TM: Thêm điểm 0 cho mỗi câu chính đã hỏi nhưng chưa trả lời
            TM->>WF: Activity GenerateSessionSummary
            WF->>AI: gRPC GenerateSessionSummary
            AI-->>WF: SessionSummaryResponse (suy ra performance_rating nếu cần)
            WF-->>TM: SessionSummary
        end
    else EvaluateSession thành công
        Note over TM: Tóm tắt + coverage + per-question<br/>đã có trong kết quả holistic
    end

    TM->>TM: PhaseSummary → PhaseCompleted<br/>Dựng ScoreEntry[] qua questionIndexForID
    TM->>WF: Activity EmitSessionCompleted
    WF->>WF: overallScoreFromSummary(summary)
    WF->>K: publish session.completed (bao DomainEvent)<br/>{ sessionId, summary, scores[], overall_score,<br/>duration_seconds, currentSubPhase, languagePreference }
    opt Emit lỗi
        WF-->>TM: lỗi (chỉ ghi log, workflow vẫn hoàn thành)
    end
    TM-->>TM: WorkflowResult { FinalPhase: completed }

    K->>GW: session.completed (group api-gateway-session-completed)
    GW->>PG: BEGIN
    GW->>PG: completeWithEvaluation: UPDATE interview_sessions<br/>status='completed', completed_at=NOW(), overall_score,<br/>duration_seconds (lấy từ payload, payload = 0 thì suy từ started_at),<br/>summary, coverage_json (nếu summary.coverage có mục)
    opt Có coverage
        GW->>PG: INSERT evaluation_runs (completed)
    end
    loop Với mỗi scoreEntry
        GW->>PG: UPSERT interview_qa<br/>ON CONFLICT (session_id, question_index) DO UPDATE<br/>SET score, feedback = feedback || mới,<br/>answer_text = COALESCE(NULLIF($,''), answer_text),<br/>answer_summary / expected_answer_fit /<br/>semantic_match / expected_concepts = COALESCE(...)
        opt Có run
            GW->>PG: UPSERT evaluation_results (run_id, question_index)
        end
    end
    GW->>PG: UPDATE invites SET status='COMPLETED'<br/>WHERE session_id AND status='IN_PROGRESS'
    GW->>PG: UPDATE campaign_candidates cc SET status='COMPLETED'<br/>FROM interview_sessions s<br/>WHERE cc.campaign_id = s.campaign_id<br/>AND cc.candidate_id = s.candidate_id
    GW->>PG: COMMIT
```

## 10.12. Audit liêm chính hậu kỳ

```mermaid
sequenceDiagram
    autonumber
    participant K as Kafka
    participant IW as integrity-worker
    participant PG as PostgreSQL
    participant MN as MinIO
    participant EC as ECAPA ONNX

    K->>IW: session.completed (group ai-service-integrity-audit)<br/>hoặc session.media_ready (chỉ xử lý nếu phiên đã forfeited,<br/>vì phiên forfeited không phát session.completed)
    IW->>IW: Trích sessionId từ dạng bao (payload.sessionId)<br/>hoặc dạng phẳng
    alt Không có sessionId
        IW->>K: Commit offset (poison message, tránh redeliver vô hạn)
    else Có sessionId
        IW->>IW: _expected_audio_from_payload:<br/>len(scores) → total_questions →<br/>totalQuestions → question_count
        IW->>PG: _ensure_integrity_schema (CREATE TABLE IF NOT EXISTS)
        IW->>PG: wait_for_session_artifacts<br/>(latch backoff luỹ thừa)
        PG-->>IW: { signals, qa }

        IW->>IW: _aggregate_vision(signals)<br/>dùng MAX cho bộ đếm luỹ tích từ frontend
        IW->>IW: _aggregate_cadence(qa)<br/>từ feedback.proctor_signals.cadence

        alt Số tệp audio < 2
            IW->>IW: voice.status = SKIPPED_INSUFFICIENT_AUDIO
        else
            loop Với mỗi answer_audio_path
                IW->>MN: download_minio_object
                MN-->>IW: tệp WAV
            end
            IW->>IW: _select_baseline_and_turns:<br/>ưu tiên greeting / q-0 / 0.wav / index 0<br/>bỏ tệp < 30720 byte<br/>dự phòng: mtime sớm nhất
            alt Không có baseline hợp lệ
                IW->>IW: voice.status = SKIPPED_NO_VALID_BASELINE
            else
                IW->>EC: VoiceprintAuditor.verify_session_integrity<br/>(baseline vs từng lượt)
                EC-->>IW: overall_consistency_score<br/>(ngưỡng VOICE_SIMILARITY_THRESHOLD = 0.40)
            end
        end

        IW->>IW: fetch_proctoring_context + _scan_second_voice<br/>(persist_second_voice_events)
        IW->>IW: build_integrity_report (vision, voice, cadence,<br/>proctoring, second_voice)<br/>→ final_trust_score, integrity_tag<br/>(GREEN / YELLOW / RED), action_taken, scorecard
        IW->>PG: INSERT integrity_reports<br/>ON CONFLICT (session_id) DO UPDATE
        alt UPSERT thành công
            IW->>K: Commit offset
        else UPSERT lỗi
            IW->>IW: KHÔNG commit → sẽ retry
        end
    end
```

## 10.13. Tạo chương chép lời và video PiP

```mermaid
sequenceDiagram
    autonumber
    participant K as Kafka
    participant RM as rich-media-worker
    participant PG as PostgreSQL
    participant MN as MinIO
    participant WH as whisper.cpp (model theo setting stt.model)
    participant FF as FFmpeg

    K->>RM: session.completed HOẶC session.media_ready<br/>(group ai-service-rich-media-lowprio)
    RM->>PG: _ensure_schema (idempotent)
    RM->>PG: enqueue_job: UPSERT rich_media_jobs<br/>(session_id, manifest_revision) status='pending'
    RM->>K: Commit offset (consumer chỉ ghi hàng đợi bền vững)

    loop Job loop (rảnh thì chờ 1s, reconcile mỗi 30s)
        RM->>PG: enqueue_unhealthy_sessions (lô 20): phiên thiếu PiP/chương
        RM->>PG: claim_due_job: status IN (pending, retry_wait) đến hạn,<br/>hoặc processing hết lease → processing (lease 2700s)
        RM->>RM: process_session(wait_for_media = false)
        RM->>PG: SELECT language_preference, hotwords,<br/>câu trả lời có answer_audio_path
        RM->>PG: SELECT interview_media (video / screen)

        alt Không có chunk camera/screen nào
            RM->>PG: UPSERT interview_pip_media status='failed'<br/>'session.media_ready but no camera/screen chunks'
        else Có chunk
            loop Với mỗi chunk screen và video
                RM->>MN: download_minio_object
                RM->>FF: probe_duration_ms (độ dài thật, thay mốc 10s tạm)
            end
            RM->>PG: Ghi lại start_ms/end_ms theo độ dài đã probe
            loop Với mỗi WAV câu trả lời
                RM->>MN: download_minio_object
                RM->>RM: ensure_pcm_wav_16k + wav_duration_ms
            end
            RM->>RM: compute_question_timeline_offsets<br/>(quy về trục thời gian toàn cục của PiP)
            loop Với mỗi WAV
                RM->>WH: build_chapters_for_qa (Whisper mức từ, 1 thread)
                WH-->>RM: danh sách câu + mốc thời gian
                RM->>WH: transcribe_answer_for_write_back
                RM->>PG: write_back_answer_text (lỗi → mark_offline_attempted)
            end
            RM->>PG: maybe_emit_offline_ready (phát stt.offline.ready khi đủ)
            opt Có chương
                RM->>PG: _replace_chapters:<br/>DELETE rồi INSERT ... ON CONFLICT DO UPDATE
            end
            RM->>MN: Tải clip TTS (giọng AI)
            RM->>FF: stitch_pip_from_chunks(screen, camera, tts_clips)
            alt Ghép lỗi hoặc PiP quá ngắn so với dự kiến
                RM->>PG: UPSERT status='failed'<br/>'ffmpeg PiP stitch failed' / 'PiP output is too short'
            else Ghép thành công
                RM->>MN: fput_object sessions/{sid}/pip/interview-pip.mp4<br/>content_type video/mp4
                RM->>FF: probe_duration_ms
                RM->>PG: UPSERT interview_pip_media<br/>minio_path, duration_ms, status='ready'
                opt Không tạo được chương nào từ WAV
                    RM->>RM: ensure_pcm_wav_16k(pip.mp4) → pip_audio.wav
                    RM->>WH: build_chapters_for_qa (question_index nhỏ nhất)
                    RM->>PG: _replace_chapters (chương dự phòng)
                end
            end
        end

        alt Có PiP ready và có chương
            RM->>PG: mark_ready: rich_media_jobs.status='ready'
        else Chưa đủ đầu ra
            RM->>PG: schedule_retry: retry_wait, backoff luỹ thừa<br/>sau RICH_MEDIA_MAX_ATTEMPTS (8) lần → 'failed'
        end
    end
```

## 10.14. HR xuất báo cáo (in / lưu PDF từ trình duyệt)

```mermaid
sequenceDiagram
    autonumber
    actor HR as HR
    participant FE as frontend<br/>/reports/{sessionId}/print
    participant GW as api-gateway
    participant BR as Hộp thoại in<br/>của trình duyệt

    HR->>FE: Bấm "Xuất báo cáo" (mở tab mới)
    FE->>GW: GET /history/{sessionId} (cookie access_token)
    alt Không có quyền / lỗi
        GW-->>FE: 403 / 404
        FE-->>HR: Hiện lỗi, không in
    else Có quyền HR
        GW-->>FE: session + questions[]
        par Dữ liệu tuỳ chọn
            FE->>GW: GET /media/sessions/{sessionId}
        and
            FE->>GW: GET /reports/{sessionId}/transcript-review
        and
            FE->>GW: GET /cv/{cvId}/analysis, /cv/{cvId}/match
        end
        GW-->>FE: media, integrity, corrections, CV/JD
        FE->>FE: Render bản in (A4) và chờ document.fonts.ready
        FE->>BR: window.print()
        BR-->>HR: "Lưu dưới dạng PDF" (hoặc in giấy)
    end
```

## 10.15. Phục hồi sau khi Temporal worker khởi động lại

```mermaid
sequenceDiagram
    autonumber
    participant TM as Temporal Server
    participant W1 as Worker cũ
    participant W2 as Worker mới
    participant AI as ai-service

    Note over W1: Đang chạy InterviewWorkflow<br/>đã hoàn thành: GenerateQuestion (greeting),<br/>GenerateQuestion (Q1), RouteNextTurn
    W1->>TM: Ghi event history sau mỗi activity<br/>(checkpoint NGẦM — không cần lệnh riêng)
    W1--xW1: Worker sập / restart

    Note over TM: Workflow task hết hạn, đưa lại vào task queue
    TM->>W2: Workflow task
    W2->>TM: Lấy event history
    TM-->>W2: Toàn bộ history

    Note over W2: SDK phát lại (replay) hàm workflow
    W2->>W2: Chạy lại InterviewWorkflow từ đầu
    W2->>W2: ExecuteActivity GenerateQuestion (greeting)<br/>→ TRẢ NGAY kết quả đã ghi, KHÔNG gọi AI Service
    W2->>W2: ExecuteActivity GenerateQuestion (Q1)<br/>→ TRẢ NGAY kết quả đã ghi
    W2->>W2: ExecuteActivity RouteNextTurn<br/>→ TRẢ NGAY kết quả đã ghi
    W2->>W2: Signal channel cũng được phát lại đúng thứ tự
    Note over W2: Trạng thái đã khôi phục:<br/>cùng CurrentPhase, cùng QuestionIndex,<br/>cùng EncourageCount / ClarifyCount / ConsecutiveRedirects

    W2->>AI: Activity TIẾP THEO (chưa từng chạy) — gọi thật
    AI-->>W2: kết quả mới
    W2->>TM: Ghi event mới vào history
```

Yêu cầu bắt buộc để replay đúng (ghi trong chú thích đầu tệp `interview_workflow.go`):
dùng `workflow.Now(ctx)` thay `time.Now()`, `workflow.Sleep()` thay `time.Sleep()`,
`workflow.Go()` thay `go`, và **không** truy cập trạng thái ngoài trực tiếp — chỉ qua
activity.

## 10.16. Gửi email mời phỏng vấn (transactional outbox + BullMQ + Resend)

Sơ đồ dưới mô tả chu trình đầy đủ của một email mời phỏng vấn từ khi HR nhấn "gửi"
đến khi trạng thái cuối cùng được ghi nhận. Đây là minh hoạ điển hình cho mẫu
*transactional outbox* kết hợp với *idempotent consumer*: không có bước nào trong
chuỗi có thể mất thông điệp hoặc gửi trùng, kể cả khi API Gateway, worker, hoặc
provider gặp sự cố ở bất kỳ điểm nào.

```mermaid
sequenceDiagram
    autonumber
    actor HR
    participant FE as frontend
    participant GW as api-gateway<br/>MailController
    participant MS as MailService
    participant TX as TransactionManager
    participant PG as PostgreSQL
    participant MR as MailOutboxRelay
    participant BQ as BullMQ<br/>queue 'mail'
    participant MW as mail-worker<br/>MailDeliveryWorker
    participant RS as Resend
    participant WB as WebhookController

    HR->>FE: Nhấn "Gửi thư mời"
    FE->>GW: POST /invites/:id/send { subject, body }<br/>hoặc POST /mail/bulk-send { invite_ids[], ... }

    GW->>MS: sendInvitationEmail(command)
    MS->>TX: execute(fn)
    TX->>PG: BEGIN
    MS->>PG: findInviteDetails (SELECT ... FOR SHARE,<br/>người gọi phải là thành viên tổ chức)
    MS->>PG: findCampaignMail: campaign_mails<br/>(content_snapshot + design_html_snapshot nếu đã gắn)
    Note over MS,PG: Render biến {{candidate_name}},<br/>{{interview_url}} vào subject/body/html
    MS->>MS: idempotency_key =<br/>invitation:{invite_id}:sha256(subject, text, html)
    MS->>PG: INSERT INTO email_deliveries<br/>ON CONFLICT (idempotency_key) DO UPDATE<br/>(giữ status nếu QUEUED/PROCESSING/RETRY_WAIT,<br/>ngược lại đặt lại QUEUED) RETURNING *
    MS->>PG: INSERT INTO mail_outbox (delivery_id, status='PENDING')
    TX->>PG: COMMIT
    PG-->>MS: delivery row (status=QUEUED)
    MS-->>GW: delivery
    GW-->>FE: 201 { id, status: 'QUEUED' }

    Note over MR: Vòng lặp nền định kỳ
    Note over MR: setInterval 1s (MAIL_OUTBOX_RELAY_ENABLED=true ở api-gateway)
    MR->>PG: claimBatch: SELECT ... FROM mail_outbox<br/>WHERE (status IN ('PENDING','FAILED') AND available_at ≤ NOW())<br/>OR (status='ENQUEUED' AND locked_at quá 10 phút)<br/>LIMIT 50 FOR UPDATE SKIP LOCKED<br/>→ UPDATE status='ENQUEUED', locked_at=NOW()
    PG-->>MR: due rows
    MR->>BQ: add('mail.delivery', { deliveryId })<br/>jobId = mail-delivery:{deliveryId}<br/>opts: { attempts: 5, backoff: exponential 1s }
    opt enqueue lỗi
        MR->>PG: UPDATE mail_outbox SET status='FAILED',<br/>available_at = NOW() + 5s
    end

    Note over MW: Process riêng (MAIL_WORKER_PROCESS=true)<br/>không mở cổng HTTP, concurrency MAIL_WORKER_CONCURRENCY (2),<br/>giới hạn MAIL_RATE_LIMIT_MAX (2) job / 1000 ms
    MW->>BQ: Worker nhận job 'mail.delivery'
    BQ-->>MW: { deliveryId }
    MW->>PG: UPDATE email_deliveries SET status='PROCESSING',<br/>processing_at=NOW(), attempts+=1<br/>WHERE id=$1 AND (status IN ('QUEUED','RETRY_WAIT')<br/>OR PROCESSING quá 5 phút) RETURNING ...
    PG-->>MW: delivery (rỗng → đóng mail_outbox ENQUEUED nếu delivery đã ở trạng thái cuối, bỏ qua)
    Note over MW,PG: Mỗi 10s: INSERT/UPDATE mail_worker_heartbeats<br/>(worker_id, last_seen_at)

    alt Resend thành công (2xx)
        MW->>RS: POST /emails (Idempotency-Key: idempotency_key, timeout 15s)
        RS-->>MW: 200 { id: provider_message_id }
        MW->>PG: UPDATE email_deliveries<br/>SET status='SENT', sent_at=NOW(),<br/>provider_message_id=$1
        MW->>PG: UPDATE mail_outbox SET status='DONE'
    else Rate limit (429) hoặc 5xx
        RS-->>MW: 429 / 5xx
        MW->>PG: UPDATE email_deliveries SET status='RETRY_WAIT', last_error=$1<br/>UPDATE mail_outbox SET status='FAILED',<br/>available_at = NOW() + LEAST(300, 2^(attempts+1)*5) giây
        Note over MW,BQ: Ném RecordedProviderFailure → BullMQ retry với backoff luỹ thừa
    else Lỗi vĩnh viễn (4xx không phải 429)
        RS-->>MW: 4xx
        MW->>PG: UPDATE email_deliveries SET status='FAILED',<br/>failed_at=NOW(), last_error=$1<br/>UPDATE mail_outbox SET status='DONE'
    end

    Note over RS,WB: Webhook bất đối xứng từ provider
    RS->>WB: POST /mail/webhooks/resend<br/>Headers: svix-id, svix-timestamp, svix-signature
    WB->>WB: verifyHmac(SHA256, RESEND_WEBHOOK_SECRET,<br/>"${svix-id}.${svix-timestamp}.${rawBody}")<br/>và svix-timestamp trong ±5 phút
    alt Chữ ký hợp lệ
        WB->>PG: INSERT email_webhook_events<br/>ON CONFLICT (provider, provider_event_id) DO NOTHING
        WB->>PG: UPDATE email_deliveries SET status='SENT' / 'DELIVERED' /<br/>'BOUNCED' / 'COMPLAINED' (chỉ nâng trạng thái, không hạ)
        WB-->>RS: 201 { received: true }
    else Chữ ký sai / timestamp lệch
        WB-->>RS: 400 Invalid Resend webhook signature
    end

    Note over HR,FE: HR theo dõi trạng thái qua GET /mail và GET /mail/:id,<br/>gửi lại bằng POST /mail/:id/resend
```

Ba điểm thiết kế đáng chú ý trong luồng này:

1. **Nguồn sự thật duy nhất là PostgreSQL.** BullMQ chỉ đóng vai trò vận chuyển; nếu
   Redis mất dữ liệu, `MailOutboxRelay` sẽ enqueue lại các hàng còn `PENDING` hoặc
   `FAILED` (và hàng `ENQUEUED` quá 10 phút) trong `mail_outbox`. `POST /mail/bulk-send` còn
   enqueue trực tiếp sau khi commit (cùng `jobId`, relay chỉ là lưới an toàn). Đây là lý do migration `26-mail-delivery.sql` tạo
   partial index `WHERE status IN ('PENDING','FAILED')` để relay quét hiệu quả.
2. **Idempotency hai lớp.** Lớp trong: khoá `idempotency_key` (`invitation:{invite_id}:` + SHA-256 của
   subject, text, html đã render) là `UNIQUE` trong `email_deliveries` — nếu HR bấm "gửi" hai
   lần với cùng nội dung, `INSERT ... ON CONFLICT DO UPDATE` trả về cùng một bản ghi (không đổi
   status nếu đang chờ/xử lý; nội dung sửa đổi tạo khoá mới nên là một lần gửi mới). Lớp ngoài: khoá này được truyền sang Resend như
   `Idempotency-Key` header, đảm bảo provider cũng không gửi trùng.
3. **Tách tiến trình worker.** Container `mail-worker` dùng chung image với
   `api-gateway` nhưng khởi động qua nhánh `MAIL_WORKER_PROCESS=true` trong `main.ts`,
   gọi `NestFactory.createApplicationContext(AppModule)` thay vì `NestFactory.create`.
   Hệ quả: tiến trình worker không mở cổng HTTP, không mount controller, và không
   cạnh tranh thread với traffic REST — quan trọng khi provider giới hạn
   `MAIL_RATE_LIMIT_MAX=2` email/giây.

## 10.17. HR ghi quyết định tuyển dụng

```mermaid
sequenceDiagram
    autonumber
    actor HR as Recruiter
    participant FE as frontend<br/>DecisionPanel
    participant GW as api-gateway<br/>ReportController
    participant DS as ReportDecisionService
    participant AC as ReportAccessService
    participant PG as PostgreSQL

    HR->>FE: Mở /reports/{sessionId}
    FE->>GW: GET /reports/{sessionId}/decision
    GW->>DS: get(userId, sessionId, platformAdmin?)
    DS->>AC: load(operation = decision_review)
    AC-->>DS: OK (thành viên tổ chức hoặc admin nền tảng có audit)
    DS->>PG: SELECT hr_decisions JOIN users<br/>ORDER BY decided_at DESC LIMIT 20
    PG-->>DS: history[]
    DS-->>FE: { current, history }

    HR->>FE: Chọn shortlist / hold / reject + ghi chú
    FE->>GW: PUT /reports/{sessionId}/decision { decision, note }
    Note over GW: @Roles(Recruiter), chỉ recruiter — admin chỉ đọc
    GW->>DS: set(userId, sessionId, input)
    alt decision lạ, note quá dài, hoặc reject thiếu lý do (ngắn hơn 3 ký tự)
        DS-->>FE: 400 Bad Request
    else Hợp lệ
        DS->>AC: assertReportReady(userId, sessionId)<br/>(thành viên tổ chức, không có đường vòng admin)
        alt Không phải thành viên / báo cáo chưa sẵn sàng
            AC-->>FE: 404 / 400
        else OK
            DS->>PG: BEGIN
            DS->>PG: INSERT hr_decisions (session_id, decision, note, decided_by)
            DS->>PG: INSERT audit_logs 'hr_decision_set'<br/>payload { decision_id, decision, has_note }
            DS->>PG: COMMIT
            DS-->>FE: DecisionView { id, decision, note, decided_by, decided_at }
            FE-->>HR: Toast "Đã lưu quyết định", làm mới lịch sử
        end
    end
```

Quyết định cũ không bị sửa hay xoá: mỗi lần đổi ý là một hàng mới, hàng mới nhất là quyết định hiện tại
(`/reports` lấy nó qua `LEFT JOIN LATERAL` thành cột `hr_decision`).

## 10.18. Tạm dừng phiên khi không có đầu vào (luật 3 phút)

```mermaid
sequenceDiagram
    autonumber
    actor C as Candidate
    participant FE as frontend<br/>useIdleDisconnect
    participant WS as api-gateway<br/>RealtimeGateway
    participant TR as SessionActivityTracker
    participant WD as IdleSessionWatchdogService
    participant PS as InterviewProctoringService
    participant PG as PostgreSQL

    loop Ứng viên còn thao tác
        C->>FE: chuột / phím / cuộn / nói
        FE->>WS: session:input (≤ 1 lần / 15 giây)
        WS->>TR: touchInput(sessionId)
        TR->>PG: UPDATE interview_sessions<br/>SET last_input_at = NOW() WHERE status = 'interviewing'<br/>(điều tiết 15 giây)
    end

    alt Trình duyệt còn sống: 3 phút không có đầu vào
        FE->>FE: markRecordingPaused, stopMedia, stopAllAudio
        FE->>WS: POST /interviews/sessions/{id}/interrupt<br/>reasons = [idle_timeout]
        WS->>PS: interruptSession(...)
    else Trình duyệt không phản hồi (đóng tab, mất mạng)
        loop mỗi 30 giây
            WD->>PG: findIdleInterviewing(225 giây, 50)
            PG-->>WD: sessions[]
            WD->>PG: isIdleInterviewing(id, 225 giây)
            WD->>PS: interruptSession(userId, id, { reasons: [idle_timeout] })
        end
    end
    PS->>PG: status = paused, INSERT session_interrupt_events<br/>(idle_timeout là cảnh báo: không tăng attempt_count)
    PS-->>FE: session:interrupted (Socket.IO)
    FE-->>C: Lớp phủ "bạn đã không hoạt động", nút Tiếp tục
    C->>FE: Tiếp tục
    FE->>WS: POST /interviews/sessions/{id}/resume
    WS->>PG: status = interviewing, last_input_at = NOW()
```
