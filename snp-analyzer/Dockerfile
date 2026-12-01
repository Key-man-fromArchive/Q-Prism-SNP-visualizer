# Stage 1: Build React frontend
FROM node:22-slim AS frontend-build

ARG VITE_APP_BASE_PATH=/
ENV VITE_APP_BASE_PATH=${VITE_APP_BASE_PATH}

WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# Vite outputs to ../app/static-react/ relative to frontend dir
RUN npm run build

# Stage 2: Python runtime
FROM python:3.12-slim

# The base image lags Debian security fixes (ASG audit 2026-12: libzstd1,
# zlib1g, apt); rebuilding picks up whatever Debian has published since.
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
# The base image's pip carries published advisories (ASG monthly audit
# 2026-12); upgrade it before it installs anything.
RUN pip install --no-cache-dir --upgrade "pip>=26.2" \
 && pip install --no-cache-dir -r requirements.txt

COPY app/ ./app/

# Build provenance, surfaced by GET /api/version and the page footer. Optional:
# an image built without them reports the version alone rather than guessing.
ARG APP_BUILD_SHA=""
ARG APP_BUILD_TIME=""
ENV APP_BUILD_SHA=${APP_BUILD_SHA} \
    APP_BUILD_TIME=${APP_BUILD_TIME}

# Copy React build output (Vite outputs to /build/app/static-react/)
COPY --from=frontend-build /build/app/static-react/ ./app/static-react/

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
