# Plan — Kaizen fix-all (XL)

Branch tích hợp: `kaizen/2026-10-17` (từ `main`@cfcd207 + commit WIP hotwords a50383e). Không push, không merge main.
Mỗi task = 1 subagent, 1 worktree + branch riêng, commit trong worktree. Lead merge nối tiếp vào branch tích hợp, chạy lại test sau mỗi merge.
Chia task theo **vùng file không giao nhau** để tránh xung đột.

## Wave 1 — sửa lỗi audit (song song)
| ID | Vùng file (độc quyền) | Nội dung (mã finding trong audit.md) |
|---|---|---|
| A | `docker-compose*.yml`, `docker/**`, `scripts/*tunnel*`, `*.bat`, `.github/**`, `*/Dockerfile*`, `.env.example`, `Makefile`, `README.md` (phần infra), `scripts/proto-gen.sh` | C1, C2(seed/demo guard phần SQL+migration), H10, H11, migration atomic + trùng version 22, pin image, workflow-service USER, CI (bỏ `||`, frontend lint/tsc/build, gitleaks), proto plugin pin, xóa `JWT_SECRET` chết. KHÔNG thêm resource limits (thuộc F). |
| B1 | `api-gateway/src/realtime/**`, `api-gateway/src/interviews/**`, các spec lỗi tsc | H1, Namespace sockets, poison consumer → DLQ (session-completed, workflow-events), no_answer rollback + validate turnId, attach audio idempotent, closing handshake questionId, regex hotwords, socket JWT expiry, sửa 9 lỗi tsc. |
| B2 | `api-gateway/src/{auth,files,cv,media,mail,retention,settings,campaigns,main.ts,database}/**` | C2 (assertProductionSecrets), jwt expiry Number, refresh reuse detection, upload POST policy + statObject, COMPLAINED, /internal/settings guard, pagination, retention loop+lock+skip lỗi, bỏ fallback mật khẩu MinIO/DB. |
| C1 | `ai-service/src/messaging/**`, `ai-service/src/audit/**`, `ai-service/src/extraction/**`, `ai-service/src/**/db_pool.py`, `idempotent_store.py`, handlers | H3, H4, H5, H6, pooled connection trong handler, DLQ không log PII, idempotency claim atomic + TTL durable, PoolError chờ. |
| C2 | `ai-service/src/cv_analysis/groq_client.py` (+tách file nếu >500 dòng), `ai-service/src/ai_servicer.py`, `ai-service/src/interview/**`, `ai-service/src/audio/recording/**` | H7 tách lane, budget is_active, parse JSON, gRPC status mapping, StreamAudio cleanup + cap, prompt injection delimiting, OpenAI double fallback, TTS persistence executor bounded. KHÔNG đụng STT/TTS engine (thuộc F). |
| D | `workflow-service/**` | 12 finding Go (RouteNextTurn fail, greeting commandCh, reuse policy, gRPC status, Kafka nil client, session.completed retry, analytics ctx, non-retryable validation, read model, drain mode, replay test). Mọi thay đổi workflow bọc `GetVersion`. |
| E | `frontend/**` | C3, H8, H9, StrictMode, ack khi sessionStorage lỗi, key={sessionId}, timer cleanup, global-error, security headers, RoleGuard trang HR, 5 lint error. |

## Wave 1 song song — thiết kế tải (read-only)
| F-plan | Plan agent: đo footprint hiện tại (container, model, worker) → thiết kế cấu hình 30 phiên trên 16GB RAM / 6–8GB VRAM. |

## Wave 2 — tối ưu tải (sau khi merge wave 1)
| F | ai-service STT/TTS engine + config, `docker-compose` resource limits/profile, thông số worker | Theo thiết kế F-plan, kiểm bằng `scripts/system-tests/benchmark_concurrent_load.mjs` nếu hạ tầng chạy được. |

## Wave 3 — dọn rác (sau cùng, trên branch tích hợp)
| G | toàn repo | Tìm file/script/code không được tham chiếu → xóa, liệt kê trong commit; xóa worktree cũ (sau khi xem edit chưa commit). |

## Kiểm chứng sau mỗi merge
api-gateway: lint + tsc + jest · ai-service: pytest · workflow-service: vet + test · frontend: lint + tsc + vitest. `graphify update .` cuối cùng.
