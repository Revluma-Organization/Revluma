# Revluma Python intelligence service.
# Build context is this python/ folder. Production runs on Render free (see
# deploy/render-free-tier.md); the same image is built by wrangler for the
# staged Cloudflare migration (deploy/cloudflare.md). Works on any Docker host.
FROM python:3.11.9-slim

# lightgbm and xgboost need OpenMP at runtime.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgomp1 ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt

COPY . .

EXPOSE 8000
CMD ["sh", "-c", "exec uvicorn src.serving.api:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
