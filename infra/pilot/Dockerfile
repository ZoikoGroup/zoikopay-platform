# Local development image; production packaging is a later release decision.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends clamav clamav-freshclam poppler-utils tesseract-ocr \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /var/lib/clamav && chown node:node /var/lib/clamav
WORKDIR /workspace
RUN npm install --global pnpm@12.23.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.pilot.json turbo.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/psp-simulator/package.json ./apps/psp-simulator/package.json
COPY apps/corex-stub/package.json ./apps/corex-stub/package.json
COPY modules/control/package.json ./modules/control/package.json
COPY modules/execution/package.json ./modules/execution/package.json
COPY modules/finance/package.json ./modules/finance/package.json
COPY modules/governance/package.json ./modules/governance/package.json
COPY packages/shared-kernel/package.json ./packages/shared-kernel/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/money/package.json ./packages/money/package.json
COPY packages/testing/package.json ./packages/testing/package.json
RUN pnpm install --frozen-lockfile
COPY apps ./apps
COPY modules ./modules
COPY packages ./packages
COPY scripts/pilot ./scripts/pilot
COPY db/pilot-migrations ./db/pilot-migrations
RUN pnpm pilot:build
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && sed -i '/^NotifyClamd /d' /etc/clamav/freshclam.conf && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /var/lib/zoiko-kyc && chown node:node /var/lib/zoiko-kyc
USER node
EXPOSE 4100
CMD ["node", "apps/api/dist/main.js"]
