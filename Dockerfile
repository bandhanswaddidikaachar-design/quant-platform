# QuantPlatform Multi-Service Production Image (Pay + Router + Backbone)
# Zero runtime npm dependencies — Node 24 Alpine + non-root user
FROM node:24-alpine AS builder
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm --filter @quant-os/quant-pay install --frozen-lockfile && pnpm --filter @quant-os/quant-pay build
RUN pnpm --filter @quant-os/quant-router install --frozen-lockfile && pnpm --filter @quant-os/quant-router build
RUN pnpm --filter @quant-os/quant-backbone install --frozen-lockfile && pnpm --filter @quant-os/quant-backbone build

FROM node:24-alpine AS runtime
WORKDIR /app
RUN addgroup -S quant && adduser -S quant -G quant
COPY --from=builder /app/services/quant-pay/dist ./services/quant-pay/dist
COPY --from=builder /app/services/quant-pay/package.json ./services/quant-pay/package.json
COPY --from=builder /app/services/quant-router/dist ./services/quant-router/dist
COPY --from=builder /app/services/quant-router/package.json ./services/quant-router/package.json
COPY --from=builder /app/services/quant-backbone/dist ./services/quant-backbone/dist
COPY --from=builder /app/services/quant-backbone/package.json ./services/quant-backbone/package.json
USER quant
ENV NODE_ENV=production PORT=4002 SERVICE_ENTRY=services/quant-pay/dist/src/server.js
EXPOSE 4002 4003 4004
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4002) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["sh", "-c", "node $SERVICE_ENTRY"]
