FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --chown=node:node package.json package-lock.json README.md ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --chown=node:node public ./public
COPY --chown=node:node src ./src
RUN mkdir -p /data && chown node:node /data

ENV APP_CLOUD_MODE=1 \
    BIND_HOST=0.0.0.0 \
    PORT=4387 \
    DATA_DIR=/data \
    CMP_BROWSER_PATH=/usr/bin/chromium \
    CMP_BROWSER_HEADLESS=1 \
    CMP_BROWSER_NO_SANDBOX=1

USER node
EXPOSE 4387
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4387/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
