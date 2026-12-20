# syntax=docker/dockerfile:1

FROM node:24-slim AS builder
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY prisma ./prisma

ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
RUN npm ci && npx prisma generate

COPY index.html tsconfig.json tsconfig.app.json tsconfig.node.json vite.config.ts ./
COPY public ./public
COPY src ./src
COPY apps ./apps
COPY packages ./packages

RUN npm run build:web

FROM node:24-slim AS runner
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4000
ENV TIJORI_DATA_DIR=/data
ENV TIJORI_UI_DIST=/app/dist
ENV TIJORI_MIGRATIONS_DIR=/app/prisma/migrations
ENV TRUST_PROXY=true

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/web-build ./web-build
COPY --from=builder /app/prisma ./prisma

RUN mkdir -p /data && chown -R node:node /data /app

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["sh", "-c", "mkdir -p \"${TIJORI_DATA_DIR:-/data}/workspaces\" && chown -R node:node \"${TIJORI_DATA_DIR:-/data}\" && exec su -s /bin/sh node -c 'exec node web-build/server.cjs'"]
