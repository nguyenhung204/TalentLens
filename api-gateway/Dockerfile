# syntax=docker/dockerfile:1.7

FROM node:20-alpine AS builder

WORKDIR /app

# Generated proto TS resolves modules from /generated/ts (sibling of /app),
# so install its compile-time deps there — do not copy host node_modules.
COPY generated/ts/package.json generated/ts/package-lock.json* /generated/ts/
RUN --mount=type=cache,target=/root/.npm \
  if [ -f /generated/ts/package-lock.json ]; then npm ci --prefix /generated/ts; else npm install --prefix /generated/ts; fi
COPY generated/ts/*.ts /generated/ts/

# Install deps and build api-gateway
COPY api-gateway/package*.json ./
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
RUN --mount=type=cache,target=/root/.npm npm ci

COPY api-gateway/ .
RUN npm run build

FROM node:20-alpine

WORKDIR /app

# Chromium for Puppeteer PDF export (use system browser, not bundled Chrome).
RUN apk add --no-cache \
      curl \
      chromium \
      nss \
      freetype \
      harfbuzz \
      ca-certificates \
      ttf-freefont \
      font-noto

ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true \
    CHROME_PATH=/usr/bin/chromium

COPY --from=builder /app/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev

COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /generated /generated
COPY --chown=node:node proto/ /proto/

USER node

EXPOSE 3001

CMD ["node", "dist/app/src/main.js"]
