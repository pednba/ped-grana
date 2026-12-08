# Build a partir da raiz do repositório: docker build -f apps/server/Dockerfile -t ped-grana .
FROM node:22-bookworm-slim AS build
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @ped/web build && pnpm --filter @ped/server build \
  && pnpm --filter @ped/server deploy --prod /out && cp -r apps/server/dist /out/dist && cp -r apps/web/dist /out/web

FROM node:22-bookworm-slim
ENV NODE_ENV=production PED_DATA_DIR=/data PED_WEB_DIR=/app/web PED_HOST=0.0.0.0 PED_PORT=8080
WORKDIR /app
COPY --from=build /out /app
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
CMD ["node", "dist/main.js"]
