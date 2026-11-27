FROM node:22.14.0-alpine3.21 AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/

RUN npm ci

COPY packages/shared packages/shared
COPY apps/api apps/api

RUN npm run build --workspace=@commerce-os/shared && npm run build --workspace=@commerce-os/api
RUN npm prune --omit=dev && \
    rm -rf apps/api/dist/integration && \
    find packages/shared/dist apps/api/dist -type f \( -name "*.test.*" -o -name "*.spec.*" -o -name "*.map" \) -delete

FROM node:22.14.0-alpine3.21 AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN apk add --no-cache tini && \
    addgroup -S appgroup && \
    adduser -S appuser -G appgroup

COPY --chown=appuser:appgroup --from=builder /app/package.json ./
COPY --chown=appuser:appgroup --from=builder /app/node_modules ./node_modules
COPY --chown=appuser:appgroup --from=builder /app/packages/shared/package.json ./packages/shared/
COPY --chown=appuser:appgroup --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --chown=appuser:appgroup --from=builder /app/apps/api/package.json ./apps/api/
COPY --chown=appuser:appgroup --from=builder /app/apps/api/dist ./apps/api/dist
COPY --chown=appuser:appgroup --from=builder /app/apps/api/drizzle ./apps/api/drizzle

USER appuser
EXPOSE 4000

ENTRYPOINT ["/sbin/tini", "--"]

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.API_PORT || 4000) + '/api/v1/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/api/dist/main.js"]
