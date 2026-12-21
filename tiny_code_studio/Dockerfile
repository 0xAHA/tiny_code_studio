ARG BUILD_FROM=ghcr.io/home-assistant/aarch64-base-python:3.14-alpine3.24

# ---- Stage 1: bundle the editor (Node is only needed at build time and is discarded)
FROM node:24-alpine AS frontend
WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN node build.mjs

# ---- Stage 2: the actual app - Python standard library + static files, nothing else
FROM ${BUILD_FROM}
ARG BUILD_VERSION=dev
ENV TCS_VERSION=${BUILD_VERSION} \
    TCS_STATIC=/app/static \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
WORKDIR /app
COPY server/server.py /app/server.py
COPY --from=frontend /src/dist /app/static
CMD ["python3", "/app/server.py"]
