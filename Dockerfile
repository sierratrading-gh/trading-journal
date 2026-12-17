# syntax=docker/dockerfile:1
# Trading Journal — single core image bundling the NestJS API, the built React SPA
# (served same-origin by the API), and the local voice-note transcriber sidecar.
# External market-data and trade-activity providers run separately (see providers/Dockerfile
# and the `providers` supervisor service in docker-compose.yml) and talk inbound to `/api/ingest/*`.

# ---- Stage 1: build the Node workspaces (libs, API, web) --------------------
FROM node:22-trixie-slim AS builder
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/reconstruction/package.json ./packages/reconstruction/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN npm ci

COPY . .
RUN npx prisma generate --config apps/api/prisma.config.ts \
  && npm run build \
  && mkdir -p /app/apps/api/node_modules

# ---- Stage 2: runtime (Node API + SPA + local voice transcriber) ------------
FROM node:22-trixie-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app/apps/api

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
       python3 python3-venv openssl ca-certificates ffmpeg espeak-ng \
  && rm -rf /var/lib/apt/lists/*

# Local voice sidecar: Parakeet TDT 0.6B v3 (STT) + Kokoro-82M v1.0 (TTS) via ONNX Runtime.
COPY apps/voice-transcriber /app/apps/voice-transcriber
RUN python3 -m venv /opt/venv \
  && /opt/venv/bin/pip install --no-cache-dir --upgrade pip \
  && /opt/venv/bin/pip install --no-cache-dir /app/apps/voice-transcriber
ENV PYTHON_BIN=/opt/venv/bin/python

ARG VOICE_CUDA=0
ARG WHISPER_CUDA=0
RUN if [ "$VOICE_CUDA" = "1" ] || [ "$VOICE_CUDA" = "true" ] || [ "$WHISPER_CUDA" = "1" ] || [ "$WHISPER_CUDA" = "true" ]; then \
      /opt/venv/bin/pip uninstall -y onnxruntime && \
      /opt/venv/bin/pip install --no-cache-dir onnxruntime-gpu nvidia-cublas-cu12 nvidia-cudnn-cu12; \
    fi
ENV LD_LIBRARY_PATH=/opt/venv/lib/python3.13/site-packages/nvidia/cublas/lib:/opt/venv/lib/python3.13/site-packages/nvidia/cudnn/lib
ENV STT_MODELS_DIR=/data/stt-models
ENV TTS_MODELS_DIR=/data/tts-models

COPY --from=builder /app/node_modules /app/node_modules
COPY --from=builder /app/apps/api/node_modules /app/apps/api/node_modules
COPY --from=builder /app/package.json /app/package.json
COPY --from=builder /app/packages /app/packages
COPY --from=builder /app/apps/api/dist /app/apps/api/dist
COPY --from=builder /app/apps/api/package.json /app/apps/api/package.json
COPY --from=builder /app/apps/api/tsconfig.json /app/apps/api/tsconfig.json
COPY --from=builder /app/apps/api/prisma /app/apps/api/prisma
COPY --from=builder /app/apps/api/prisma.config.ts /app/apps/api/prisma.config.ts
COPY --from=builder /app/apps/web/dist /app/apps/web/dist

COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

EXPOSE 3001
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["node", "dist/main.js"]
