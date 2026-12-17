# syntax=docker/dockerfile:1.20
# 1.20 is the first frontend with COPY --parents outside labs.
# Shared build for React Router SSR apps. Build: docker build --build-arg APP=erp -t carbon/erp .
ARG APP
# SOURCEMAPS=1 keeps node_modules sourcemaps for a debuggable image. Nothing
# reads them at runtime (no --enable-source-maps), so they go by default.
ARG SOURCEMAPS=0

# Lockfile, patches and workspace manifests only. Both installs build on this,
# so they rerun when a dependency changes, not on every source edit.
# slim, not the full node image — every native dep ships prebuilt, nothing needs the toolchain.
FROM node:26.14.0-slim AS manifests
WORKDIR /repo
# Node 25 and later no longer bundle corepack. 0.36.0 is the one Node 24 shipped,
# and it runs the pnpm of package.json's packageManager.
RUN npm install --global corepack@0.36.0 && corepack enable
# Store on a cache mount, so a lockfile change fetches only what is new.
ENV pnpm_config_store_dir=/pnpm/store
# The pull request checked the lockfile against minimumReleaseAge; here that
# only re-reads the registry for every package.
ENV pnpm_config_minimum_release_age=0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
# Only the apps this image can build — the rest would bust this layer for nothing.
COPY --parents apps/erp/package.json apps/mes/package.json packages/*/package.json docs/content/package.json ./

FROM manifests AS deps
# --ignore-scripts keeps the root postinstall out: it builds workspace source,
# which is not here yet (`build` runs the same tasks through turbo). The rebuild
# then runs the dependencies' own install scripts. docs is here for
# docs/content alone: a project whose folder has no package.json fails a
# frozen install unless it is left out.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store,sharing=locked \
    pnpm install --frozen-lockfile --ignore-scripts --filter '!docs' \
    && pnpm rebuild -r --filter '!carbon' --filter '!docs'
COPY turbo.json lingui.config.js ./
# Read by the //#generate:mcp turbo task.
COPY scripts ./scripts
# @carbon/content (glossary, the agent's doc corpus) lives with the docs it serves.
COPY docs/content ./docs/content
COPY packages ./packages
ARG APP
COPY apps/${APP} ./apps/${APP}

FROM deps AS build
ARG APP
# The app builds need more than node's default ~2 GB heap.
ARG NODE_OPTIONS="--max-old-space-size=8024"
ENV NODE_OPTIONS=${NODE_OPTIONS}
RUN --mount=type=cache,id=turbo,target=/repo/.turbo,sharing=locked \
    pnpm run build:${APP}

# --- Bootstrap image (DB migrations + first-boot seed) ---------------------
# Runs two commands, both in packages/database: `supabase migration up` and
# `pnpm run db:seed`. It installs that one package and nothing else, so it does
# not build on `deps`. It keeps the supabase CLI and oxc-node that `runner`
# strips for its CVE posture, so it is never exposed and is scanned
# report-only. Kept BEFORE `runner` so `runner` stays the default build stage.
FROM node:26.14.0-slim AS bootstrap-deps
WORKDIR /repo
RUN npm install --global corepack@0.36.0 && corepack enable
ENV pnpm_config_store_dir=/pnpm/store
# The pull request checked the lockfile against minimumReleaseAge; here that
# only re-reads the registry for every package.
ENV pnpm_config_minimum_release_age=0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
# @carbon/config is the one workspace package the install needs; neither
# command loads @carbon/logger, so it is left out. Manifests first, so a new
# migration does not reinstall.
COPY --parents packages/config/package.json packages/database/package.json ./
# --ignore-scripts keeps the root postinstall out (it needs turbo and the whole
# repo); the rebuild then runs the dependencies' own install scripts. The
# supabase CLI's binary is an optional dependency for each platform
# (@supabase/cli-linux-x64…), installed like any package.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store,sharing=locked \
    pnpm install --frozen-lockfile --filter @carbon/database --ignore-scripts \
    && pnpm --filter @carbon/database rebuild
# A workspace install always brings the root project's tooling too (vite,
# turbo, oxlint, sst…), most of the store. Keep only what the two commands
# load: the package's runtime dependencies, oxc-node and the supabase CLI,
# followed through the store's own links; delete every other store entry.
RUN node - <<'EOF'
const fs = require("node:fs");
const path = require("node:path");

const store = "/repo/node_modules/.pnpm";
const pkg = require("/repo/packages/database/package.json");
const kept = new Set();

function keep(fromDir, name) {
  const link = path.join(fromDir, name);
  // Absent: an optional dependency for another platform, or a workspace
  // package this stage does not copy.
  if (!fs.existsSync(link)) return;
  const id = path.relative(store, fs.realpathSync(link)).split(path.sep)[0];
  if (id.startsWith("..") || kept.has(id)) return;
  kept.add(id);
  const own = require(path.join(link, "package.json"));
  // Peers too: pnpm links them beside the package, and a required one is
  // loaded like any dependency.
  const deps = { ...own.dependencies, ...own.optionalDependencies, ...own.peerDependencies };
  for (const dep of Object.keys(deps)) keep(path.join(store, id, "node_modules"), dep);
}

for (const name of [...Object.keys(pkg.dependencies), "@oxc-node/cli", "supabase"]) {
  keep("/repo/packages/database/node_modules", name);
}
for (const entry of fs.readdirSync(store)) {
  if (entry === "node_modules" || entry.startsWith(".") || kept.has(entry)) continue;
  fs.rmSync(path.join(store, entry), { recursive: true, force: true });
}

// A kept package whose link now points at a deleted entry would fail at
// migrate or seed time; fail the build instead.
const dangling = [];
for (const id of kept) {
  const dir = path.join(store, id, "node_modules");
  for (const name of fs.readdirSync(dir)) {
    const names = name.startsWith("@")
      ? fs.readdirSync(path.join(dir, name)).map((child) => `${name}/${child}`)
      : [name];
    for (const linked of names) {
      const link = path.join(dir, linked);
      if (fs.lstatSync(link).isSymbolicLink() && !fs.existsSync(link)) dangling.push(`${id} -> ${linked}`);
    }
  }
}
if (dangling.length > 0) throw new Error(`pruned a kept package's dependency:\n${dangling.join("\n")}`);
console.log(`kept ${kept.size} store packages`);
EOF
RUN find node_modules -type f \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \
        -o -name '*.md' -o -name '*.map' \) -delete 2>/dev/null || true
COPY packages/config ./packages/config
COPY packages/database ./packages/database

FROM node:26.14.0-slim AS bootstrap
# slim ships no CA certs, and the supabase CLI is a Go binary that verifies TLS
# against the system store — migrations default to sslmode=require.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN npm install --global corepack@0.36.0 && corepack enable
# Runs as node (uid 1000), never root, and owns what it may write: the
# supabase CLI keeps state in packages/database/supabase/.temp.
# Pre-seeded corepack cache, so `pnpm exec` never dials npmjs from the migrate Job.
ENV COREPACK_HOME=/home/node/.cache/node/corepack
COPY --chown=1000:1000 --from=bootstrap-deps /root/.cache/node/corepack /home/node/.cache/node/corepack
COPY --chown=1000:1000 --from=bootstrap-deps /repo /repo
WORKDIR /repo/packages/database
USER 1000:1000
CMD ["bash"]

# The image's former name. BYOC builds it by this target; remove once it
# builds `bootstrap`.
FROM bootstrap AS ops

# --- Runtime dependency tree ----------------------------------------------
# The app's production dependencies, installed on their own: what the built
# server loads from node_modules. The bundle inlines everything else, so that
# is @carbon/serve, which the start script runs from source, and whatever the
# bundle leaves external (erp's AI SDK). @carbon/database's too: the chart's
# wait-for-migrations init container runs this image in packages/database
# and loads pg from there. Every package lists in
# `dependencies` only what its runtime code imports, so no build tool, CLI or
# test runner is installed here. Its own stage, so the files it deletes leave
# no layer behind in `runner`. Builds on `manifests`, so a source edit keeps it.
FROM manifests AS prod-deps
ARG APP
ARG SOURCEMAPS
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store,sharing=locked \
    pnpm install --prod --frozen-lockfile --prefer-offline --ignore-scripts \
      --filter-prod "${APP}..." --filter-prod @carbon/database
RUN find node_modules -type f \( -name '*.d.ts' -o -name '*.d.mts' \
        -o -name '*.d.cts' -o -name '*.md' \) -delete 2>/dev/null || true ; \
    if [ "${SOURCEMAPS}" != "1" ]; then \
        find node_modules -type f -name '*.map' -delete 2>/dev/null || true ; \
    fi

# Debian slim with only the Node binary of the node image: the same glibc
# build, without the npm, corepack, yarn and headers that image adds around it.
FROM debian:trixie-slim AS runner
ARG APP
# The server runs as node (uid 1000, as in the official image), never root. It
# reads the files copied below and writes only to the temp dir.
RUN groupadd --gid 1000 node \
    && useradd --uid 1000 --gid node --shell /bin/sh --create-home node
# Node 26's binary links libatomic, which debian:trixie-slim does not ship (the
# node image installs it for itself).
RUN apt-get update \
    && apt-get install -y --no-install-recommends libatomic1 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=node:26.14.0-slim /usr/local/bin/node /usr/local/bin/node
WORKDIR /repo
ENV NODE_ENV=production
ENV PORT=3000
# Date derivation assumes UTC until company/location timezones are threaded everywhere
ENV TZ=UTC
# Least-changing first: dependencies, then source, then the build.
COPY --from=prod-deps /repo/node_modules ./node_modules
COPY --from=prod-deps /repo/packages ./packages
COPY --from=prod-deps /repo/apps/${APP} ./apps/${APP}
# The server bundle inlines every other workspace package, so three things
# ship as source: @carbon/serve and the app's server entry, which the start
# script runs, and the migration files, whose names the wait-for-migrations
# init container reads (it loads pg from packages/database).
COPY packages/serve ./packages/serve
COPY packages/database/supabase/migrations ./packages/database/supabase/migrations
COPY apps/${APP}/server ./apps/${APP}/server
COPY --from=build /repo/apps/${APP}/build ./apps/${APP}/build
EXPOSE 3000
WORKDIR /repo/apps/${APP}
USER 1000:1000
# The start script's own command (apps/*/package.json), run by Node as the
# container's first process, so a stop signal reaches the server and it closes
# cleanly. A script runner in between (pnpm, node --run) swallows the signal.
CMD ["node","./server/node.ts"]
