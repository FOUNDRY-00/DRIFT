# Stage 1: Build TypeScript server, SDK, and React web client
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund

COPY tsconfig.json tsconfig.client.json vite.config.ts metadata.json ./
COPY server.ts ./
COPY src ./src
COPY sdk ./sdk
COPY client ./client

RUN npm run lint && npm run build

# Stage 2: Minimal production runtime
FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV DRIFT_ENVIRONMENT=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV DRIFT_PERSISTENCE_DIR=/var/lib/drift/data
ENV DRIFT_MEDIA_STORAGE_DIR=/var/lib/drift/media

COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

COPY --from=builder /app/dist ./dist

RUN mkdir -p /var/lib/drift/data /var/lib/drift/media && \
    chown -R node:node /var/lib/drift /app

USER node

EXPOSE 3000
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e 'fetch("http://127.0.0.1:3000/api/v1/health/ready").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))'

CMD ["node", "dist/server.js"]
