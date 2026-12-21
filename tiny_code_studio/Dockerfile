# ---- Stage 1: bundle the editor (Node is only needed at build time and is discarded)
FROM node:24-alpine AS frontend
WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN node build.mjs

# ---- Stage 2: the actual app - Python standard library + static files, nothing else
# Multi-arch base: Home Assistant builds with --platform, so the right variant is picked.
FROM ghcr.io/home-assistant/base-python:3.14-alpine3.24
ARG BUILD_VERSION=dev
LABEL org.opencontainers.image.title="Tiny Code Studio" \
      org.opencontainers.image.description="Featherweight VS Code-style config editor for Home Assistant" \
      org.opencontainers.image.source="https://github.com/0xAHA/tiny_code_studio" \
      org.opencontainers.image.licenses="MIT"
ENV TCS_VERSION=${BUILD_VERSION} \
    TCS_STATIC=/app/static \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
WORKDIR /app
COPY server/server.py /app/server.py
COPY --from=frontend /src/dist /app/static
CMD ["python3", "/app/server.py"]
