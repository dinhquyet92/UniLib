# syntax=docker/dockerfile:1.7
# Ảnh chạy thật cho UniLib. Một tệp, nhiều đích (docs/dac-ta/cai-dat-van-hanh.md mục 3.1):
#   api (cũng chạy worker, unilib-admin, ingest, export, rewrap-keys), web, admin, media-gateway, sip-bridge, tools.
# Dựng:  docker build --target api -t unilib/api:dev .
# Máy sau proxy có chứng chỉ riêng: thêm --build-arg HTTPS_PROXY=... --secret id=ca,src=<tệp chứng chỉ>.

ARG NODE_IMAGE=node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm CI=1
ENV PATH=$PNPM_HOME:$PATH
# Phiên bản pnpm lấy từ packageManager trong package.json.
COPY package.json /src/package.json
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi \
 && corepack enable && cd /src && corepack prepare --activate
WORKDIR /src

# Bước 1: chỉ cần các package.json và lockfile để cài; thay mã nguồn không làm mất lớp này.
FROM base AS manifests
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps ./apps
COPY packages ./packages
RUN find apps packages -mindepth 2 -maxdepth 2 -type f ! -name package.json -delete \
 && find apps packages -mindepth 2 -maxdepth 2 -type d -exec rm -rf {} +

FROM base AS deps
COPY --from=manifests /src/ ./
COPY .npmrc* ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi \
 && pnpm install --frozen-lockfile

# Bước 2: dựng toàn bộ (packages trước, rồi các ứng dụng).
FROM deps AS build
COPY . .
RUN pnpm packages && pnpm -r --filter './apps/*' build

# Bước 3: mỗi ứng dụng một cây chỉ có phụ thuộc chạy thật (pnpm deploy --prod).
FROM build AS deploy-api
RUN pnpm --filter @unilib/api deploy --prod --legacy /out
FROM build AS deploy-web
RUN pnpm --filter @unilib/web deploy --prod --legacy /out
FROM build AS deploy-admin
RUN pnpm --filter @unilib/admin deploy --prod --legacy /out
FROM build AS deploy-gateway
RUN pnpm --filter @unilib/media-gateway deploy --prod --legacy /out
FROM build AS deploy-sip
RUN pnpm --filter @unilib/sip-bridge deploy --prod --legacy /out

# Ảnh chạy: không root (UID cố định), không công cụ dựng.
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production NODE_OPTIONS=--enable-source-maps
# Nạp trước: log JSON, cổng ops (/healthz /readyz /metrics ở OPS_PORT, mặc định 9100), đọc bí mật từ *_FILE, từ chối cấu hình trỏ về máy này.
ENV OPS_PORT=9100
RUN groupadd --gid 10001 unilib && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin unilib
WORKDIR /app
USER 10001:10001

FROM runtime AS api
ENV OPS_SERVICE=api
COPY --from=deploy-api --chown=0:0 /out/ /app/
# Worker: node --import @unilib/ops/register dist/worker.js (OPS_SERVICE=worker, đặt ở compose). Lệnh vận hành: node dist/export.js, dist/ingest.js, dist/rewrap-keys.js.
EXPOSE 3000
CMD ["node", "--import", "@unilib/ops/register", "--import", "@unilib/telemetry/register", "dist/main.js"]

FROM runtime AS media-gateway
ENV OPS_SERVICE=media-gateway
COPY --from=deploy-gateway --chown=0:0 /out/ /app/
CMD ["node", "--import", "@unilib/ops/register", "--import", "@unilib/telemetry/register", "dist/main.js"]

FROM runtime AS sip-bridge
COPY --from=deploy-sip --chown=0:0 /out/ /app/
CMD ["node", "dist/main.js"]

# Next.js cần ghi cache vào .next/cache: compose gắn tmpfs ở đó (hệ tệp gốc vẫn chỉ đọc).
FROM runtime AS web
ENV OPS_SERVICE=web
COPY --from=deploy-web --chown=0:0 /out/ /app/
CMD ["node", "--import", "@unilib/ops/register", "--import", "@unilib/telemetry/register", "node_modules/next/dist/bin/next", "start"]

FROM runtime AS admin
ENV OPS_SERVICE=admin
COPY --from=deploy-admin --chown=0:0 /out/ /app/
CMD ["node", "--import", "@unilib/ops/register", "--import", "@unilib/telemetry/register", "node_modules/next/dist/bin/next", "start"]

# Công cụ vận hành: migrate, sao lưu (cần psql, pg_dump bản 18). Lấy từ ảnh PostgreSQL chính thức
# thay vì apt (không phụ thuộc kho gói ngoài); chép Node từ ảnh Node.
FROM postgres:18-bookworm@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0 AS tools
COPY --from=base /usr/local/bin/node /usr/local/bin/node
RUN groupadd --gid 10001 unilib 2>/dev/null; useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin unilib
WORKDIR /app
COPY ops ./ops
COPY docs/database ./docs/database
COPY scripts/db.mjs ./scripts/db.mjs
ENV PATH=/usr/lib/postgresql/18/bin:$PATH
USER 10001:10001
ENTRYPOINT []
CMD ["node", "ops/migrate/migrate.mjs", "status"]
