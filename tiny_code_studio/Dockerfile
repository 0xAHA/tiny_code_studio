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
ARG BUILD_ARCH=amd64
ARG BUILD_VERSION=dev
ARG HA_CLI_VERSION=6.2.0
LABEL org.opencontainers.image.title="Tiny Code Studio" \
      org.opencontainers.image.description="Featherweight VS Code-style config editor for Home Assistant" \
      org.opencontainers.image.source="https://github.com/0xAHA/tiny_code_studio" \
      org.opencontainers.image.licenses="MIT"
ENV TCS_VERSION=${BUILD_VERSION} \
    TCS_STATIC=/app/static \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
# Terminal tools, plus Home Assistant's `ha` command (the same binary the Terminal & SSH app uses).
RUN apk add --no-cache bash bash-completion curl git jq less nano ncurses openssh-client-default \
    && curl -fsSL -o /usr/bin/ha \
        "https://github.com/home-assistant/cli/releases/download/${HA_CLI_VERSION}/ha_${BUILD_ARCH}" \
    && chmod a+x /usr/bin/ha

COPY rootfs/ /
RUN chmod a+x /usr/local/bin/ha
WORKDIR /app
COPY server/ /app/
COPY --from=frontend /src/dist /app/static
CMD ["python3", "/app/server.py"]
