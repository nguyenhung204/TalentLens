# API Gateway

NestJS HTTP/WebSocket gateway for the AI Interview Platform (HR screening).

## Role

- Auth (JWT + refresh), RBAC (`admin` / `recruiter` / `candidate`)
- Organizations, campaigns, invites, question bank
- CV upload (presigned MinIO), JD CRUD, interview sessions
- Socket.IO namespace `/interview` for realtime audio STT/TTS
- Kafka outbox + consumers; gRPC clients to AI Service and Workflow Service

## Run locally

```bash
# From repo root — infra + all services
docker compose up -d

# Or gateway alone (requires Postgres, Redis, Kafka, MinIO, AI + Workflow)
cd api-gateway
npm install
npm run start:dev
```

Default port: `3001`. Health: `GET /health`.

## Key env vars

See root `.env.example`. Notable:

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` / `DB_*` | PostgreSQL |
| `REDIS_URL` | Rate limit + BullMQ |
| `KAFKA_BROKERS` | Outbox / events |
| `MINIO_*` | Private object storage (presigned URLs) |
| `JWT_SECRET` | Access token signing |
| `AI_SERVICE_URL` | gRPC AI Service |
| `WORKFLOW_SERVICE_URL` | gRPC Workflow Service |

## Scripts

```bash
npm run test          # unit + property tests
npm run test:e2e      # e2e (if configured)
npm run proto:generate
```
