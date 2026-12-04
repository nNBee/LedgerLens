FROM node:24.22.3-bookworm-slim AS build

WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY tsconfig.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
RUN pnpm install --frozen-lockfile

COPY apps/api apps/api
COPY apps/web apps/web
COPY packages/contracts packages/contracts
RUN pnpm check && LEDGERLENS_DOCKER_BUILD=1 pnpm test && pnpm build

FROM node:24.22.3-bookworm-slim AS production

WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 \
    DATABASE_PATH=/data/ledgerlens.sqlite IMPORT_STAGING_DIR=/data/import-staging

RUN install -d -o node -g node -m 0750 /data/import-staging \
    && chown node:node /data \
    && chmod 0750 /data

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate \
    && pnpm install --prod --filter @ledgerlens/api... --frozen-lockfile

COPY --from=build --chown=node:node /app/apps/api/dist apps/api/dist
COPY --from=build --chown=node:node /app/apps/web/dist apps/web/dist
COPY --from=build --chown=node:node /app/packages/contracts/dist packages/contracts/dist

USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
CMD ["node", "apps/api/dist/server.js", "--serve-web"]
