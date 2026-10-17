FROM golang:1.22-alpine AS builder

WORKDIR /app/workflow-service

# Install grpc_health_probe and wget
RUN apk add --no-cache wget && \
    GRPC_HEALTH_PROBE_VERSION=v0.4.25 && \
    wget -qO/bin/grpc_health_probe https://github.com/grpc-ecosystem/grpc-health-probe/releases/download/${GRPC_HEALTH_PROBE_VERSION}/grpc_health_probe-linux-amd64 && \
    chmod +x /bin/grpc_health_probe

# Copy go module files from monorepo root context
COPY workflow-service/go.mod workflow-service/go.sum* ./

# Copy generated Go proto code — the go.mod replace directive points to ../generated/go
# which resolves to /app/generated/go relative to WORKDIR /app/workflow-service
COPY generated/go/ /app/generated/go/

RUN go mod download

COPY workflow-service/ .

RUN CGO_ENABLED=0 GOOS=linux go build -o /app/server ./cmd/server

FROM alpine:3.19

WORKDIR /app

# Fixed non-root uid/gid (same 10001 convention as ai-service). The server only
# needs to read its binary and listen on 50052 (>1024), so no root is required.
ARG APP_UID=10001
ARG APP_GID=10001
RUN apk add --no-cache ca-certificates &&     addgroup -S -g "${APP_GID}" app &&     adduser -S -D -H -u "${APP_UID}" -G app app

COPY --from=builder /bin/grpc_health_probe /bin/grpc_health_probe
COPY --from=builder /app/server .

USER ${APP_UID}:${APP_GID}

EXPOSE 50052

CMD ["./server"]
