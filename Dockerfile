# syntax=docker/dockerfile:1

FROM --platform=$TARGETPLATFORM node:24-alpine AS build
# argon2 falls back to compiling its addon when no musl prebuild fits.
RUN apk add --no-cache python3 make g++
RUN npm install -g pnpm@12.4.1
WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build
# Self-contained production copy without symlinks into the workspace.
RUN pnpm --filter @tailgrain/api deploy --legacy --prod /out/api

FROM node:24-alpine
RUN apk add --no-cache tini
WORKDIR /app/api
COPY --from=build /out/api ./
COPY --from=build /repo/apps/web/dist /app/web/dist
RUN chmod +x dist/cli.js && ln -s /app/api/dist/cli.js /usr/local/bin/tailgrain \
 && mkdir -p /data /logs && chown node:node /data
VOLUME /data

ARG APP_VERSION=dev
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    TAILGRAIN_DATA_DIR=/data \
    TAILGRAIN_LOGS_DIR=/logs \
    TAILGRAIN_WEB_DIR=/app/web/dist \
    APP_VERSION=$APP_VERSION

USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD ["tailgrain", "healthcheck"]
ENTRYPOINT ["tini", "--"]
CMD ["tailgrain", "serve"]
