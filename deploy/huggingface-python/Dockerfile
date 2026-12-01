# Revluma Python intelligence service on a free Hugging Face Docker Space.
#
# The Space repo holds only this Dockerfile and README.md. The source code is
# cloned from the private GitHub repo at build time with a read-only token
# (Space secret GITHUB_TOKEN), so no code is published on Hugging Face.
# Every endpoint except /health already requires the x-internal-key header,
# so a public Space exposes exactly what the Render service exposes today.
FROM python:3.11.9-slim

# lightgbm and xgboost need OpenMP at runtime; git is for the clone.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git libgomp1 ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Hugging Face runs the container as uid 1000.
RUN useradd -m -u 1000 user
USER user
ENV HOME=/home/user \
    PATH=/home/user/.local/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /home/user

# Branch or tag to deploy. Override with a Space variable named GIT_REF.
ARG GIT_REF=main
ARG GIT_REPO=Revluma-Organization/Revluma

# Bump REBUILD (Space variable) or use "Factory rebuild" to pull new code.
ARG REBUILD=0
RUN --mount=type=secret,id=GITHUB_TOKEN,mode=0444,required=true \
    git clone --depth 1 --branch "$GIT_REF" \
      "https://x-access-token:$(cat /run/secrets/GITHUB_TOKEN)@github.com/${GIT_REPO}.git" src-repo \
 && mv src-repo/python app \
 && rm -rf src-repo

WORKDIR /home/user/app
RUN pip install --user -r requirements.txt

EXPOSE 7860
CMD ["sh", "-c", "uvicorn src.serving.api:app --host 0.0.0.0 --port ${PORT:-7860} --proxy-headers --forwarded-allow-ips='*'"]
