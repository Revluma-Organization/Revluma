# Revluma Node API — image for the staged Cloudflare Containers migration
# (deploy/cloudflare.md; requires the paid Workers plan). Production runs on
# Render free today (deploy/render-free-tier.md). Build context is this
# Backend/ folder; `wrangler deploy` builds and pushes it.
FROM node:22-slim

WORKDIR /app

ENV NODE_ENV=production \
    PORT=8080

# What `npm ci` needs: package.json's postinstall runs `prisma generate`
# through scripts/run-prisma.js against prisma/, so those must exist before
# install. bcrypt and Prisma download their prebuilt binaries here.
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
COPY scripts ./scripts
RUN npm ci --no-audit --no-fund

# Application code. `.env*` is never copied: runtime config arrives as
# container environment from the Worker (cloudflare/worker.js).
COPY src ./src
COPY server.js ./

EXPOSE 8080

# `npm start` runs prestart → `prisma migrate deploy` first (same as Render),
# then boots the server.
CMD ["npm", "start"]
