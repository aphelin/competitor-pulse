FROM node:22-slim AS builder

WORKDIR /app
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci

COPY tsconfig.json nest-cli.json ./
COPY src ./src

# Prune devDependencies before copying into the runtime image; strip optional peer
# `typescript` (marked devOptional by @prisma/client) and regenerate Prisma Client.
RUN ./node_modules/.bin/prisma generate \
    && npm run build \
    && npm prune --omit=dev --no-audit --no-fund \
    && rm -rf node_modules/typescript node_modules/.bin/tsc node_modules/.bin/tsserver \
    && ./node_modules/.bin/prisma generate

FROM node:22-slim AS runner

WORKDIR /app
ENV NODE_ENV=production

RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/dist ./dist
COPY docker-entrypoint.sh ./docker-entrypoint.sh

RUN chmod 555 ./docker-entrypoint.sh
USER node

EXPOSE 3000

ENTRYPOINT ["./docker-entrypoint.sh"]
