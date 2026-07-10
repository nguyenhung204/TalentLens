FROM node:20-alpine AS builder

WORKDIR /app

# Copy generated proto types first (needed for build)
COPY generated/ts/ /generated/ts/

# Install deps and build
COPY api-gateway/package*.json ./
RUN npm ci

COPY api-gateway/ .
RUN npm run build

FROM node:20-alpine

WORKDIR /app

RUN apk add --no-cache curl

COPY --from=builder /app/package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY --from=builder /generated /generated
COPY proto/ /proto/

EXPOSE 3001

CMD ["node", "dist/app/src/main.js"]
