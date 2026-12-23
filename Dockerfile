# syntax=docker/dockerfile:1
FROM node:26.15.0-alpine AS base
WORKDIR /app

FROM base AS pnpm
RUN npm install --global --no-fund --no-audit pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.v2.json ./
COPY packages/sdk/package.json packages/sdk/
COPY packages/runner/package.json packages/runner/
COPY apps/server/package.json apps/server/

# Tutte le dipendenze, per compilare e per i test.
FROM pnpm AS build
RUN pnpm install --frozen-lockfile --filter "@mockme/server..."
COPY packages packages
COPY apps apps
RUN pnpm --filter "@mockme/server..." run build

# `docker build --target test .` esegue i test con gli stessi moduli nativi,
# la stessa libc e lo stesso utente dell'immagine finale.
FROM build AS test
RUN chown -R node:node apps packages
USER node
RUN pnpm --filter "@mockme/server..." run test

FROM pnpm AS production
RUN pnpm install --frozen-lockfile --prod --filter "@mockme/server..."

FROM base
ENV NODE_ENV=production
COPY --from=production /app ./
COPY --from=build /app/packages/sdk/dist packages/sdk/dist
COPY --from=build /app/packages/runner/dist packages/runner/dist
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/apps/server/examples apps/server/examples
USER node
WORKDIR /app/apps/server
EXPOSE 4001
CMD ["node", "dist/main.js", "examples/login"]
