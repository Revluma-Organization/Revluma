# Revluma Node backend — production image.
# Runs on the Oracle VM via deploy/oracle/docker-compose.yml; works on any
# Docker host. Builds natively for the VM's architecture (Ampere A1 = arm64;
# Prisma ships linux-arm64 engines, bcrypt is prebuilt for both arches).
FROM node:20-bookworm-slim AS deps
WORKDIR /app
# Prisma engines need OpenSSL at generate time and at runtime.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./
COPY scripts ./scripts
# postinstall runs "prisma generate" (prisma is a production dependency).
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:20-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
COPY --from=deps /app/node_modules ./node_modules
COPY . .
EXPOSE 8080
# npm start -> prestart runs `prisma migrate deploy`, then `node server.js`.
CMD ["npm", "start"]
