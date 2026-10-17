# Rules check — kaizen/2026-10-17 (lead, sau khi merge A,B1,B2,C1,C2,D,E,I,F + dọn rác)

Kiểm chứng trên branch tích hợp (a5ef480):
| Service | Lệnh | Kết quả |
|---|---|---|
| api-gateway | `npx tsc --noEmit -p tsconfig.json` · `npm run lint -- --quiet` · `npm test -- --runInBand` | sạch · 0 error · 96 suites / 824 tests PASS |
| ai-service | `DB_HOST=db.invalid python -m pytest -q -p no:cacheprovider` | 1214 passed, 13 skipped, 0 failed |
| workflow-service | `go vet ./... && go test ./... -count=1` | PASS mọi package |
| frontend | `npx tsc --noEmit` · `npm run lint` · `npm test -- --run` | sạch · 0 error (69 warning) · 64 files / 391 tests PASS |
| compose | `config -q` base và base+gpu+student30 (env giả) | OK cả hai |
| secrets | `grep -rnE "interview_secret|minioadmin" ai-service/src ai-service/scripts workflow-service (non-test)` | rỗng |

## 1. Tổ chức
- Feature folder: PASS — module mới nằm đúng vùng (`kafka/kafka-dead-letter.service.ts`, `infrastructure/connection_config.py`, `internal/dbconfig`, `messaging/delivery.py`…).
- Không circular: PASS — `cv_analysis` không import `messaging` (bộ phân loại lỗi DB đặt ở `infrastructure`); Go: signal names lặp có chủ đích để tránh cycle workflow→kafka.
- Mặt tiền: PASS — util CV export qua `src/cv/index.ts`; `groq_client.py` tách nhưng giữ import path cũ.
- Tái dùng: PASS — gỡ bản sao `extractContact` trong cv-import; 1 nguồn DSN cho Go và cho ai-service; 1 helper ánh xạ gRPC status (ai-service, workflow-service); 1 delivery loop cho consumer + 2 worker.
## 2. Thiết kế
- 1 việc/hàm: PASS (consumer Go tách handleWithRetry/deadLetter/commit…).
- Lặp vs trừu tượng: PASS.
- Scope: PASS — mọi thay đổi map tới finding trong audit.md hoặc quyết định user (tunnel, 30 phiên, dọn rác). Knob tải mặc định tắt.
- Business logic không biết framework: PASS.
## 3. Quy ước
- Tên/hằng: PASS.
- Error handling 1 kiểu/repo: PASS (transient→retry, permanent→DLQ ở cả 3 service).
- Lint/format: PASS (gateway prettier toàn src).
- ≤500 dòng: **NGOẠI LỆ (nợ có sẵn, không tăng thêm)** — `frontend/hooks/use-interview-session.ts` (~1030), `frontend/components/interview-room-shell.tsx` (~780), `ai-service/src/audio/transcription/engines/whisper.py` (~908), `frontend/components/report/candidate-review-content.tsx` (527). Tách cần e2e luồng phỏng vấn → đề xuất job riêng. File mới/được tách trong đợt này đều ≤500.
## 4. Type & biên
- Validate ở biên: PASS (gRPC session_id/event_type, upload statObject, socket sessionId).
- Không `any` lén: PASS (`unknown | null` dư thừa đã gỡ).
## 5. Sống còn
- Test: PASS — test mới cho từng finding (xem results/*.md); replay test Temporal với history thật.
- Không commit secret: PASS — `.env*` gitignored; gitleaks job mới trong CI.
- Lý do kiến trúc trong commit body: PASS.
- Boy Scout: PASS.

## Chưa kiểm được (không có hạ tầng trên máy này)
- `docker build` thật (Dockerfile.workers, image MinIO pin digest), migration 34/36/37 trên Postgres thật, SQL attach audio idempotent trên DB thật, benchmark 30 phiên trên GPU đích, GIL/audio_ctx đo thực nghiệm.
