# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

COPY . .

# Keep MediaPipe fully local at runtime. The worker tries this directory before
# its CDN fallback, so air-gapped interview clients retain face detection.
RUN mkdir -p public/models/wasm \
    && cp node_modules/@mediapipe/tasks-vision/wasm/vision_wasm* public/models/wasm/

# Mic uplink: pcm (default, all browsers) | webm (MediaRecorder rollback).
ARG NEXT_PUBLIC_AUDIO_UPLINK=pcm

ENV NEXT_PUBLIC_API_URL=http://localhost:3001 \
    NEXT_PUBLIC_AUDIO_UPLINK=${NEXT_PUBLIC_AUDIO_UPLINK} \
    NEXT_TELEMETRY_DISABLED=1

RUN npm run build

FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# Standalone output contains server.js plus only the traced node_modules;
# public/ and .next/static are not bundled and must be copied alongside it.
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/public ./public

USER node

EXPOSE 3000

CMD ["node", "server.js"]
