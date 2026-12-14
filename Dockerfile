# syntax=docker/dockerfile:1.7

# ==============================================================================
# Stage 0: Bun binary for deterministic lockfile installs matching bun.lock
# ==============================================================================
FROM oven/bun:1-slim AS bun-bin

# ==============================================================================
# Stage 1: Frontend Vite build on Node.js 22 LTS (Bookworm glibc)
# ==============================================================================
FROM node:22-bookworm-slim AS builder

WORKDIR /app
COPY --from=bun-bin /usr/local/bin/bun /usr/local/bin/bun

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY index.html tsconfig.json vite.config.ts metadata.json ./
COPY src ./src
COPY public ./public

ENV NODE_ENV=production
RUN npm run build

# ==============================================================================
# Stage 2: Production-only Node dependencies (matching bun.lock)
# ==============================================================================
FROM node:22-bookworm-slim AS prod-deps

WORKDIR /app
COPY --from=bun-bin /usr/local/bin/bun /usr/local/bin/bun

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# ==============================================================================
# Stage 3: Hardened minimal runtime image for Google Cloud Run
# - Node.js 22 LTS (required for built-in node:sqlite + MuPDF WASM)
# - tini as PID 1 for reliable SIGTERM forwarding
# - Ghostscript + fontconfig + Liberation fallback fonts (alongside bundled Arabic/Mono/Liberation TTFs in server/fonts)
# - Least-privilege non-root execution (UID/GID node)
# ==============================================================================
FROM node:22-bookworm-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    fontconfig \
    fonts-liberation \
    ghostscript \
    tini \
  && fc-cache -f \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV NODE_ENV=production \
    PORT=8080

# Application code & immutable build artifacts (owned by root:root, read-only to node user)
COPY package.json tsconfig.json server.ts ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY server ./server
COPY src/lib ./src/lib
COPY public/logo-mark.png ./public/logo-mark.png
COPY public/guides ./public/guides

# Empty runtime directories owned by non-root user (never contains baked DBs, backups, or stamp assets)
RUN mkdir -p \
      /app/data/backups \
      /app/data/reports \
      /app/data/invoices \
      /app/data/assets \
      /app/server/persisted-assets \
      /app/docs \
      /app/node_modules/.cache \
  && chown -R node:node \
      /app/data \
      /app/server/persisted-assets \
      /app/docs \
      /app/node_modules/.cache

USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "./node_modules/tsx/dist/cli.mjs", "server.ts"]
