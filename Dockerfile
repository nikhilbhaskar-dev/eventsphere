# Two results from one file:
#   docker build --target api .                                  the API image
#   docker build --target worker --output build/worker .         the worker's files, for Lambda
FROM node:24.24-alpine3.25@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base
WORKDIR /app

# Only the package lists first, so changing code does not reinstall everything.
FROM base AS packages
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/shared/package.json packages/shared/

FROM packages AS api-packages
RUN npm ci --omit=dev --workspace @eventsphere/api --no-audit --no-fund

FROM packages AS worker-packages
RUN npm ci --omit=dev --workspace @eventsphere/worker --no-audit --no-fund
COPY packages/shared/src packages/shared/src
COPY apps/api/src apps/api/src
COPY apps/worker/src apps/worker/src
# npm links our own packages. Lambda gets real copies, because a zip may lose links.
RUN mkdir -p /out/apps \
  && cp -RL node_modules /out/node_modules \
  && cp -R apps/worker /out/apps/worker

FROM scratch AS worker
COPY --from=worker-packages /out /

FROM base AS api
ENV NODE_ENV=production
COPY --from=api-packages /app/node_modules node_modules
COPY packages/shared packages/shared
COPY apps/api apps/api
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s \
  CMD ["node", "-e", "fetch(`http://localhost:${process.env.PORT ?? 4000}/api/v1/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/api/src/server.js"]
