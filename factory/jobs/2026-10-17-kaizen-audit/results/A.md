STATUS: DONE

# Task A — Infra, security cấu hình, CI

**Branch**: `worktree-agent-a6358aee636c3ddef` (worktree `D:\ai-interview\.claude\worktrees\agent-a6358aee636c3ddef`).
Ghi chú: lúc giao, worktree đang ở `bfd3113` (cũ hơn `kaizen/2026-10-17`); đã `git merge --ff-only kaizen/2026-10-17` (ed419e2) trước khi sửa. Mọi commit nằm trên `ed419e2`.

| Commit | Tiêu đề |
|---|---|
| c7c81c8 | chore(infra): remove Cloudflare tunnel scripts and references |
| 28a762b | fix(infra): require infra secrets, bind all ports to loopback, auth Redis |
| 88e0926 | fix(db): atomic migrations and opt-in demo seed (SEED_DEMO_DATA) |
| f11020e | fix(infra): run workflow-service as non-root, unify Node 22 |
| 8264871 | ci: fail on install errors, gate frontend, add infra/migration/gitleaks jobs |

## Finding → trạng thái

| # | Finding | Trạng thái | File | Bằng chứng / test |
|---|---|---|---|---|
| 1 | C1 tunnel public | FIXED (xóa hẳn) | xóa `start-tunnel.bat`, `rollback-tunnel.bat`, `scripts/start-tunnel.ps1`, `scripts/rollback-tunnel.ps1`; gỡ khỏi `README.md` (§4.6, cây thư mục), `.gitignore` (`*.tunnel.bak`), `docs/15-cau-hinh-van-hanh.md:225`, `.env.example` | `grep -rn "tunnel\|cloudflared" --exclude-dir=node_modules --exclude-dir=.claude .` → chỉ còn trong `factory/jobs/...` (tài liệu audit của job, không phải script/tham chiếu) |
| 2 | H10 port bỏ qua INFRA_BIND_ADDR | FIXED | `docker-compose.yml` 9000/3001/3000 | `docker compose config`: 12/12 port `host_ip: 127.0.0.1` |
| 3 | H10 secret fallback + Redis không auth | FIXED | `docker-compose.yml` (mọi `POSTGRES_PASSWORD`/`MINIO_ROOT_*` → `${X:?X is required — see .env.example}`; Redis `--requirepass` đọc từ env container, healthcheck `REDISCLI_AUTH` + `grep PONG`; 2× `REDIS_URL=redis://:${REDIS_PASSWORD:?…}@redis:6379`; xóa `JWT_SECRET`), `.env.example` (secret để trống, thêm `REDIS_PASSWORD`, `SEED_DEMO_DATA=false`, xóa `JWT_SECRET` + `TEMPORAL_DB_PASSWORD` chết, khuyên `openssl rand -hex 32` vì giá trị nằm trong URL) | config OK với env giả; thiếu `POSTGRES_PASSWORD` → exit 1 `required variable POSTGRES_PASSWORD is missing a value: POSTGRES_PASSWORD is required — see .env.example`; grep fallback → rỗng |
| 4 | C2/H11 seed + demo data chạy mọi DB | FIXED | `docker/seed/10-seed-accounts.sql`, `docker/seed/20-development-demo-data.sql`, `docker/init-db/07-system-template-owner.sql`, `docker/init-db/34-mail-template-body-fixes.sql`, `docker/run-migrations.sh` | `docker/tests/run-migrations.test.sh` (seed off/on, giá trị cờ sai, cảnh báo) + CI job `migrations` |
| 5 | Migration không atomic + 2 file version 22 | FIXED | `docker/run-migrations.sh` | test: mọi file ≥22 + INSERT ledger cùng 1 lệnh `psql --single-transaction`; file lỗi → không có ledger, dừng; trùng version mới (≠22) → FATAL |
| 6 | Image `latest`/bên thứ ba | FIXED (theo lối lui cho MinIO) | `docker-compose.yml` | `temporalio/ui:2.55.0`; MinIO: image chính thức **không pull được** (xem dưới) → pin `firstfinger/minio:latest-amd64@sha256:264638de8c29d78c482353eeb6c88974bfccbca4375235b0c8f112cde9a62ade`; `minio-init` dùng cùng image (có sẵn `/usr/bin/mc`) thay `quay.io/minio/mc:latest`, tắt healthcheck kế thừa cho init |
| 7 | workflow-service chạy root | FIXED | `workflow-service/Dockerfile` (`USER 10001:10001`) | CI `worker-images`: build + assert `id -u` = 10001 (không build được local: Docker daemon không chạy) |
| 8 | NODE_ENV | FIXED (comment) | `docker-compose.yml` api-gateway | giữ mặc định development + comment bắt buộc `production` khi deploy |
| 9 | CI che lỗi | FIXED | `.github/workflows/ci.yml`, `.nvmrc`=22, `frontend/Dockerfile` node:22 | YAML parse OK; extra `dev` trong `ai-service/pyproject.toml` đã đủ (pytest, pytest-asyncio, hypothesis, grpcio-tools; numpy/grpc đến từ deps chính) → không sửa pyproject |
| 10 | proto plugin `@latest` | FIXED | `.github/workflows/proto-check.yml` | pin `protoc 25.1`, `protoc-gen-go@v1.33.0`, `protoc-gen-go-grpc@v1.3.0` (header `generated/go/*`), `grpcio-tools==1.81.1` (header `GRPC_GENERATED_VERSION`); `scripts/proto-gen.sh` không cài plugin → không đổi; không regen `generated/` |
| 11 | resource limits | N/A theo prompt (task F) | — | không thêm |

### Quyết định không hiển nhiên
- **Seed guard**: chuyển seed ra `docker/seed/` + runner áp sau migration khi `SEED_DEMO_DATA=true` (không ghi ledger, file idempotent). Lý do: init-db của image postgres không đọc biến env trong `.sql`, còn runner đã chạy mỗi lần `compose up` (kể cả lần đầu).
- **Migration 28 (bất biến, có checksum) phụ thuộc `admin@example.com`** và `RAISE EXCEPTION` nếu thiếu → bỏ seed thô sẽ làm hỏng initdb lẫn runner. Giải pháp: `07-system-template-owner.sql` luôn tạo `admin@example.com` dạng placeholder **không role, không org, mật khẩu bcrypt ngẫu nhiên không ai biết**; seed demo chỉ "nâng cấp" đúng placeholder (roles rỗng), admin đã cấu hình tay không bị đụng. 07 < 22 nên đổi tên an toàn với ledger.
- **29 ra khỏi init-db**: an toàn ledger vì runner chỉ duyệt file có trên đĩa (dòng ledger mồ côi bị bỏ qua). Phần sửa body mail template trong 29 cần cho mọi môi trường → chuyển nguyên văn sang `34-…` (đã diff: 34 + 20 == 29 cũ trừ header); mọi UPDATE có guard nên no-op ở DB đã chạy 29. Seed tài khoản giờ tìm org theo slug `example-corp` (thay vì "org đầu tiên") để chạy lại an toàn trên DB đã có org khác.
- **Version 22 trùng**: giữ nguyên 2 tên file (ledger khóa theo tên; đổi tên ⇒ áp lại), allowlist `22` và FATAL cho mọi trùng version khác. Ghi trong `docker/MIGRATIONS.md`.
- **MinIO**: `docker.io/minio/minio`, `docker.io/minio/mc`, `quay.io/minio/minio`, `quay.io/minio/mc` đều trả **401** cho pull ẩn danh (kiểm qua registry v2 API ngày 2026-10-17) — MinIO đã ngừng phát hành image community. Nghĩa là `quay.io/minio/mc:latest` hiện tại cũng không pull được trên máy mới. Vì vậy pin digest bản firstfinger hiện tại (image config: alpine 3.23, user `minio`, có `mc` + console đầy đủ cổng 9002).
- **Redis password không nằm trong command đã render**: `sh -c 'exec redis-server --requirepass "$$REDIS_PASSWORD"'`.

## Lệnh kiểm chứng đã chạy
- `docker compose --env-file <env giả từ .env.example> -f docker-compose.yml config -q` → exit 0; thêm `-f docker-compose.gpu.yml` → exit 0.
- Cùng lệnh với env thiếu `POSTGRES_PASSWORD` → exit 1, thông báo nêu tên biến.
- `grep -rnE ":-(minioadmin|interview_secret|dev-change-me)" docker-compose*.yml` → rỗng.
- `grep -rn "tunnel\|cloudflared" --exclude-dir=node_modules --exclude-dir=.claude .` → chỉ `factory/jobs/2026-10-17-kaizen-audit/*` (tài liệu job).
- `sh -n` / `bash -n docker/run-migrations.sh` → OK.
- `bash docker/tests/run-migrations.test.sh` → **27 pass / 0 fail**. Chạy cùng test với runner cũ → 4 FAIL (single-transaction, thứ tự, seed) ⇒ test bắt được lỗi.
- YAML parse (`yaml.safe_load`) cho `ci.yml`, `proto-check.yml`, `docker-compose.yml`, `docker-compose.gpu.yml` → OK.
- **Cách kiểm logic seed guard**: (1) test fake-psql ở trên (cờ off: không file seed nào được gọi; on: 10 → 20 sau migration cuối, trong transaction; giá trị khác true/false → FATAL trước khi gọi psql; cảnh báo khi volume cũ còn tài khoản demo mật khẩu công khai); (2) đọc kỹ thứ tự initdb (07 placeholder chạy trước 28) và luồng runner trên DB mới/cũ; (3) `docker/tests/migrations-integration.sh` chạy với PostgreSQL thật trong CI job `migrations`.
- **Không chạy được local**: job CI `migrations` (máy không có psql/postgres), build image Docker (Docker daemon không chạy), gitleaks (không cài; đã grep thay: không có `PRIVATE KEY`/key dạng `sk-`/`gsk_`/`re_`/`AKIA` trong lịch sử git).

## Checklist rules.md
1. Tổ chức — PASS: seed vào `docker/seed/`, test runner vào `docker/tests/`; tái dùng runner/ledger có sẵn, không viết runner thứ hai; style shell giữ như file gốc.
2. Thiết kế — PASS: runner tách bước (kiểm cờ, kiểm trùng version, migrate, seed/cảnh báo); không thêm tính năng ngoài prompt; không thêm resource limit.
3. Quy ước — PASS: hằng `LEGACY_DUPLICATE_VERSIONS`, `MIGRATIONS_DIR`/`SEED_DIR` có mặc định. Ngoại lệ ngưỡng 500 dòng: `docker-compose.yml` 632 dòng (config YAML, trước đó đã 611; tách compose là đổi cấu trúc triển khai, ngoài phạm vi). Repo không có linter shell/YAML; đã `sh -n`/`bash -n`/yaml parse.
4. Type & biên — PASS: validate ở biên (compose `:?`, `SEED_DEMO_DATA` chỉ nhận true/false); N/A TypeScript.
5. Sống còn — PASS: test 1 lệnh (`bash docker/tests/run-migrations.test.sh`), integration dùng DB riêng trong CI; không commit secret (`.env.example` để trống, giá trị CI là giả `ci-only-*`); lý do ghi trong commit body; Boy Scout: README bỏ mật khẩu MinIO in sẵn, `MIGRATIONS.md` cập nhật.

## Rủi ro còn lại
- **CI sẽ đỏ** cho tới khi merge B1/B2 (9 lỗi `tsc` spec api-gateway) và E (5 lỗi lint frontend). Đây là chủ đích (bỏ che lỗi). `pip install -e ".[dev]"` trên CI chưa kiểm local (pywhispercpp/vieneu/piper-tts); nếu trước đây CI sống nhờ fallback thì giờ sẽ lộ ra.
- Job `migrations` và bước build workflow-service chưa chạy thật (không có Docker/psql local) — cần xem lần CI đầu.
- Volume dev hiện có vẫn giữ `hr@example.com`/`admin@example.com` mật khẩu công khai (runner chỉ cảnh báo, không xóa dữ liệu) → user cần đổi/xóa trước khi mở DB ra ngoài.
- Role Postgres `temporal` tạo trong `01-schema.sql` với mật khẩu hard-code `temporal_secret` (không được dùng: Temporal kết nối bằng `interview`). Chỉ truy cập được qua 127.0.0.1:5432; đề xuất follow-up migration `ALTER ROLE temporal NOLOGIN` (chưa làm vì ngoài danh sách việc).
- Healthcheck `pg_isready` không `-h` có thể báo ready trong lúc initdb (socket nội bộ) — có sẵn từ trước, không đổi.
- Mật khẩu có ký tự `/ + @ :` sẽ làm hỏng `postgres://`/`redis://` URL (code dùng `new URL().password`, không decode) → `.env.example` + README hướng dẫn `openssl rand -hex 32`.
- MinIO phụ thuộc image community (firstfinger) vì không còn image chính thức công khai; đã pin digest. Về lâu dài nên tự build MinIO từ source hoặc đổi sang S3-compatible khác (quyết định kiến trúc cho lead).
- `scripts/system-tests` đăng nhập bằng tài khoản demo → cần `SEED_DEMO_DATA=true` (đã ghi README).
- Docs (03/06/14/15) còn nhắc `07-seed-accounts.sql`, `29-…`, `JWT_SECRET`, `TEMPORAL_DB_PASSWORD` → đã ghi `env-requests.md` cho lead.
