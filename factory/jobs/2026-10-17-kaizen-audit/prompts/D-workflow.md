# Task D — workflow-service Go/Temporal (TASK_ID=D)
Đọc trước: `prompts/builder-common.md` — áp dụng toàn bộ.

## Vùng sở hữu
`workflow-service/**` TRỪ `workflow-service/Dockerfile` (thuộc A). Migration số 37 (nếu cần). Không sửa proto/generated.

## Luật bắt buộc
Mọi thay đổi hành vi trong code workflow (không phải activity) PHẢI bọc `workflow.GetVersion` với changeID mới mô tả rõ (theo cách `internal/workflow/interview_run.go:~62-76`), nhánh cũ giữ nguyên hành vi để replay workflow đang chạy dở.

## Finding phải sửa
1. **RouteNextTurn lỗi bị ghi đè (HIGH)** — `internal/workflow/interview_answer.go:~164-171,68,82-87`; `applyLiveAction` default `~371`; `interview_questioning.go:~186`: khi route thất bại → không phát "accepted" receipt, không sinh câu từ bank, giữ trạng thái lỗi và kết thúc phiên theo đường system failure ĐÃ CÓ (tra cách `PhaseError`/`workflow_step_failed`/forfeit system được xử lý; KHÔNG thêm event type mới — contracts.md). Phiên không được emit `session.completed` với điểm như bình thường; nếu đường hiện có là đánh giá phần đã trả lời kèm cờ lỗi thì giữ đúng đường đó và ghi rõ.
2. **Greeting bỏ qua command** — `interview_greeting.go:~33,47`, `interview_failure.go:~87-116`: selector greeting nghe thêm `commandCh` (end/forfeited) → xử lý ngay. GetVersion.
3. **Reuse policy** — `internal/grpc/servicer.go:~75`: `WORKFLOW_ID_REUSE_POLICY_ALLOW_DUPLICATE_FAILED_ONLY`; xử lý `WorkflowExecutionAlreadyStarted` → trả thành công idempotent (cùng run) cho gateway.
4. **gRPC validate + status** — `servicer.go:~52,101,122,143,168,172,193,216,230,253-260`: validate `session_id` không rỗng, event_type hợp lệ, ngày hợp lệ → `codes.InvalidArgument`; Temporal NotFound → `codes.NotFound`; client nil → `codes.Unavailable`; dùng `serviceerror` type check. 1 helper ánh xạ dùng chung.
5. **Kafka ack-drop khi client nil** — `internal/kafka/consumer.go:~534-537,589-592` + `cmd/server/main.go:~66,85,99-103`: không ack khi Temporal client nil → trả lỗi retryable (retry → DLQ `<topic>.dlq`); và/hoặc không start consumer khi worker chưa sẵn sàng. Chọn phương án nhất quán, ghi lý do.
6. **session.completed emit lỗi** — `interview_evaluation.go:~387-396`: retry policy dài (ScheduleToClose vài phút, backoff có trần) — event có eventId deterministic nên trùng là an toàn. Hết retry → workflow fail rõ ràng (không return success). GetVersion nếu đổi option activity trong workflow code.
7. **Analytics** — `internal/analytics/aggregator.go:~55,103-107,152`: dùng ctx request + timeout; lỗi DB → trả lỗi (`codes.Unavailable`), bỏ fallback in-memory store luôn rỗng nếu không có caller thật (xóa code chết `RecordEvent`/`RecordSession*` nếu không ai gọi — grep toàn repo kể cả gateway).
8. **Activity validation non-retryable + insert idempotent** — `internal/workflow/background_activities.go:~112-120,135-143,185`: `temporal.NewNonRetryableApplicationError` cho lỗi thiếu field; INSERT audit có khóa idempotent (`ON CONFLICT DO NOTHING` theo workflowID/run hoặc key có sẵn; cần unique index → migration 37).
9. **Read model** — `internal/kafka/read_model.go:~48,70-87`: không có reader ngoài test → xóa (và consumer handler chỉ phục vụ nó, nếu không còn dùng) — nếu có lý do giữ, thêm bound + so timestamp + trả bản sao.
10. **Kafka commit/idempotency** — `consumer.go:~203,350-362`, `idempotent_store.go:~16`: sửa comment cho đúng sự thật (không tuyên bố "durable" khi là in-memory) hoặc commit đồng bộ sau xử lý; DLQ publish lỗi → không commit offset (retry). Ghi tradeoff.
11. **Drain answers khi end** — `interview_questioning.go:~145` → `drainQueuedAnswers`: ở chế độ drain chỉ claim + receipt, không emit câu hỏi mới. GetVersion.
12. **Replay test** — thêm test dùng `worker.NewWorkflowReplayer` với history JSON chụp từ test environment (tạo bằng testsuite chạy workflow rồi export history, hoặc fixture có sẵn) để bắt non-determinism; đặt trong `internal/workflow/` và chạy trong `go test ./...`.

## Tiêu chí hoàn thành (trong `workflow-service/` của worktree)
- `go vet ./...` sạch; `go test ./... -count=1` xanh, có test mới cho finding 1,2,3,4,5,6,8,11 + replay test.
- `gofmt -l .` rỗng.
