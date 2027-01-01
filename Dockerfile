# Darkframe headless server — multi-stage build on node:22-slim.
# Stage 1 compiles the renderer (dist/) and the server (dist-server/);
# stage 2 installs ONLY production deps — electron is a devDependency, so the
# ~300 MB Electron binary never lands in the image — and runs as non-root.
# linux/amd64 + linux/arm64 (Synology DS1821+ and Apple/ARM NAS alike).

# ---------------------------------------------------------------------------
# Stage 1: builder
# ---------------------------------------------------------------------------
FROM node:22-slim AS builder

WORKDIR /app

# Manifests first so the dependency layer survives source-only changes.
COPY package.json package-lock.json ./
RUN npm ci

# Full source: renderer + server builds (tsconfig.server.json excludes the
# Electron-only modules, so dist-server/ carries zero 'electron' imports).
COPY . .
RUN npm run build:renderer && npm run build:server

# ---------------------------------------------------------------------------
# Stage 2: runtime
# ---------------------------------------------------------------------------
FROM node:22-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production

COPY package.json package-lock.json ./
# Production deps only (sharp, exifr, image-size). electron-updater is a
# production dep in the manifest but is dead weight in the image (it is only
# used by the Electron shell), so it is removed without touching the manifests.
RUN npm ci --omit=dev \
  && npm uninstall --no-save electron-updater \
  && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server

# Non-root runtime user. On Synology, chown the mounted /photos and /cache to
# this uid (1000), or run the container with matching PUID/PGID.
USER node

EXPOSE 4173

# The health endpoint needs no auth and touches no disk: a 200 means the HTTP
# stack is up and the sandbox is initialized.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "const p = process.env.DARKFRAME_PORT || 4173; fetch('http://127.0.0.1:' + p + '/api/auth/status').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["node", "dist-server/server/cli.js"]