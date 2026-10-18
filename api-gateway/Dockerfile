# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS builder

WORKDIR /app

# Generated proto TS resolves modules from /generated/ts (sibling of /app),
# so install its compile-time deps there — do not copy host node_modules.
COPY generated/ts/package.json generated/ts/package-lock.json* /generated/ts/
RUN --mount=type=cache,target=/root/.npm \
  if [ -f /generated/ts/package-lock.json ]; then npm ci --prefix /generated/ts; else npm install --prefix /generated/ts; fi

# Install deps and build api-gateway.
COPY api-gateway/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

# Proto stubs after npm ci, so a proto change does not reinstall packages.
COPY generated/ts/*.ts /generated/ts/

COPY api-gateway/ .
RUN npm run build

FROM node:22-alpine

WORKDIR /app

# curl backs the compose healthcheck.
RUN apk add --no-cache curl ca-certificates

COPY --from=builder /app/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev

COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /generated /generated
COPY --chown=node:node proto/ /proto/

USER node

EXPOSE 3001

CMD ["node", "dist/app/src/main.js"]
