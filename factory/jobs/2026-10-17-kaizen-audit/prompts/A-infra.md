# Task A — Infra, security cấu hình, CI (TASK_ID=A)
Đọc trước: `prompts/builder-common.md` (cùng job folder) — áp dụng toàn bộ.

## Vùng sở hữu
`docker-compose.yml`, `docker-compose.gpu.yml`, `docker/**`, `start-tunnel.bat`, `rollback-tunnel.bat`, `scripts/start-tunnel.ps1` (+ script tunnel liên quan), `.github/**`, mọi `*/Dockerfile*`, `.env.example`, `Makefile`, `README.md` (chỉ phần nhắc tunnel/biến env/khởi động), `scripts/proto-gen.sh`, `proto/**`, `generated/**`.

## Việc phải làm
1. **Xóa tunnel** (quyết định user): xóa `start-tunnel.bat`, `rollback-tunnel.bat`, `scripts/start-tunnel.ps1` và mọi script/tài liệu chỉ phục vụ tunnel (grep `tunnel`, `cloudflared`, `trycloudflare`). Gỡ tham chiếu trong README/Makefile/docs nếu có (docs/ chỉ sửa câu nhắc tunnel).
2. **Bind**: mọi port publish trong compose (kể cả 9000, 3001, 3000, và mọi port khác) dùng `${INFRA_BIND_ADDR:-127.0.0.1}:`.
3. **Secret không fallback**: thay `${X:-default}` cho secret (Postgres, Temporal DB, MinIO root, Redis) bằng `${X:?X is required — see .env.example}`. Redis: thêm `--requirepass ${REDIS_PASSWORD}` + healthcheck dùng auth; mọi `REDIS_URL` trong compose thành `redis://:${REDIS_PASSWORD}@redis:6379`. Cập nhật `.env.example` (thêm `REDIS_PASSWORD`, `SEED_DEMO_DATA=false`; xóa `JWT_SECRET`; ghi chú tạo mật khẩu mạnh).
4. **Seed/demo guard**: `docker/init-db/07-seed-accounts.sql` và `29-development-demo-data.sql` chỉ có hiệu lực khi `SEED_DEMO_DATA=true`. Tự chọn cơ chế sạch nhất phù hợp với `docker/run-migrations.sh` và cách init-db chạy lần đầu của image postgres (vd chuyển 2 file sang `docker/seed/` và runner chỉ áp khi cờ bật; hoặc `\if` psql với biến). Đảm bảo DB đang có ledger không bị lỗi checksum (tra cách `schema_migrations` ghi tên/checksum — nếu đổi tên/nội dung làm ledger lệch, xử lý tương thích và ghi lý do).
5. **Migration runner atomic**: `docker/run-migrations.sh` chạy mỗi file + ghi ledger trong cùng 1 transaction (`--single-transaction` hoặc tương đương), `ON_ERROR_STOP=1`. Xử lý vấn đề 2 file version 22 theo contracts.md.
6. **Image**: pin `temporalio/ui`, `quay.io/minio/mc` theo tag cụ thể; thay `firstfinger/minio:latest-amd64` bằng image MinIO chính thức pin tag (kiểm tra compose/healthcheck vẫn hợp lệ; nếu image chính thức có lý do không dùng được, ghi rõ và pin digest bản hiện tại). Không đổi phiên bản postgres/kafka/temporal.
7. **workflow-service/Dockerfile**: chạy non-root (`USER` uid cố định).
8. **NODE_ENV**: api-gateway trong compose — không đổi mặc định dev, nhưng thêm comment rõ; (guard production do B2 làm trong code).
9. **CI** `.github/workflows/ci.yml`: bỏ `npm ci || npm install` → `npm ci`; bỏ fallback pip → `pip install -e ".[dev]"` (kiểm `ai-service/pyproject.toml` có extra `dev` đủ dependency test; thiếu thì bổ sung vào extra `dev` — được phép sửa `ai-service/pyproject.toml` CHỈ mục optional-dependencies dev); frontend thêm `npm run lint`, `npx tsc --noEmit`, `npm run build`; thống nhất Node 22 cho frontend (CI + `frontend/Dockerfile` + `proto-check.yml`) và thêm `.nvmrc` = 22 ở root; thêm job gitleaks (action chính thức, pin version) và `docker compose config -q` (với env giả tối thiểu).
10. **Proto**: `proto-check.yml` pin `protoc-gen-go@v1.33.0` và `protoc-gen-go-grpc` đúng version đã sinh code hiện tại (đọc header file trong `generated/go/*_grpc.pb.go`); `scripts/proto-gen.sh` cũng pin nếu nó cài plugin. Không regen `generated/` trừ khi output khác.
11. **Không** thêm resource limits/mem_limit (thuộc task F wave 2).

## Tiêu chí hoàn thành
- `docker compose config -q` thành công với `.env.example` được copy tạm sang env giả có đủ biến (chạy bằng `--env-file`), và THẤT BẠI rõ ràng khi thiếu `POSTGRES_PASSWORD`.
- `grep -rnE ":-(minioadmin|interview_secret|dev-change-me)" docker-compose*.yml` → rỗng.
- `grep -rn "tunnel\|cloudflared" --exclude-dir=node_modules --exclude-dir=.claude .` → không còn script/tham chiếu hoạt động (ghi chú lịch sử trong docs nếu có thì xóa).
- `bash -n docker/run-migrations.sh` ok; mô tả trong result cách bạn đã kiểm logic seed guard (dry-run hoặc đọc kỹ).
- YAML CI hợp lệ (parse bằng `python -c "import yaml,sys;yaml.safe_load(open(sys.argv[1]))"` nếu có pyyaml).
