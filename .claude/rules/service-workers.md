---
paths:
  - "apps/erp/public/service-worker.js"
  - "apps/mes/public/service-worker.js"
  - "apps/*/public/offline.html"
  - "apps/*/public/site.webmanifest"
  - "apps/erp/app/entry.client.tsx"
  - "apps/mes/app/entry.client.tsx"
  - "apps/erp/app/utils/service-worker.ts"
  - "apps/erp/app/utils/app-badge.ts"
  - "apps/erp/app/hooks/useAppBadge.ts"
  - "apps/erp/app/hooks/usePushSubscription.ts"
  - "packages/jobs/src/inngest/functions/notifications/send-push.ts"
---

# Service workers, the offline page, the app badge and installing

Each app's one service worker (`public/service-worker.js`, scope `/`), the
offline page, the installed app's icon badge and the web manifest.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

```bash
# The badge helpers
cd apps/erp && pnpm exec vitest list app/utils/app-badge
# The offline page and its cache names
cd ci/checks && pnpm exec vitest list src/conformance/drift/offline-page-cache-bumped
# Push delivery outcomes and the subscription cutoff
cd packages/jobs && pnpm exec vitest list src/inngest/functions/notifications/push-outcome
```

The workers themselves have no tests. Each one opens with a comment that states
what it caches and why; read it before you change the file.

Write a title as the rule ("clears the badge at zero"), never as the mechanism.

## Rules no test proves yet

- A page load answers `offline.html` only on a network failure; a server error
  page passes through (`fallbackOfflinePage`, `ensureOfflinePage`).
- The MES worker never caches a page, loader data or a private file
  (`ASSET_CACHE`, `MAX_ASSET_ENTRIES`).
- A push never passes `tag` to `showNotification`; it closes older notifications
  with that tag itself, so macOS still shows a banner.
- `useAppBadge` is mounted once: by the desktop bell or the mobile dock, never both.

## Where to start reading

- The one worker URL: `SERVICE_WORKER_URL` (`apps/erp/app/utils/service-worker.ts`).
  Both `entry.client.tsx` files and `usePushSubscription` register it.
- The workers: `apps/erp/public/service-worker.js`, `apps/mes/public/service-worker.js`.
- The badge: `useAppBadge`, `employeeCompanyIds`, `setAppBadge`; the closed-app
  count is the `count-unread` step in `send-push.ts`.

## Domain terms

- **One worker per scope** — a browser keeps one registration per scope, so push,
  offline and caching all live in the same file.
- **Badge count** — the user's unread top-level notifications (no digest
  children) in every company they are an employee of, not just the current one.
- **Offline caches** — ERP `OFFLINE_CACHE`, MES `SHELL_CACHE`. A worker saves
  `offline.html` only when it installs, and installs only when its own file changes.
- **Installable** — `site.webmanifest` keeps `id`, `start_url` and `scope` at `/`:
  Chrome's install needs `start_url`, and `id` keeps a changed manifest on the
  same installed app. `apple-touch-icon.png` is opaque white, because iOS fills
  transparency with black; `icon-maskable-512.png` keeps the mark at 60 %.
- **Badge limits** — macOS shows it only with notification permission and
  "Badge app icon" on. Chrome on macOS drops it when the window closes, and a
  later push does not bring it back.

## Never

- Add a second worker or scope. Put new worker behaviour into `service-worker.js`.
- Change `offline.html` in one app only, or without bumping both offline caches.
  The `offline-page-cache-bumped` check fails and names the new cache names.
- Cache a page or loader data in a worker: it would outlive a sign-out.
- Draw a separate dark-mode app icon: a web app gets one icon.

## How it connects

- **notifications** — `send-push` sends `badge` in the payload, omitted when
  the count fails; the push still goes.
- **auth** — the login page clears the badge on sign-out.
- **health** — `offline.html` polls `GET /health` every 10 s while the device is
  online, because the `online` event never fires when only Carbon is unreachable.
- **docs, academy, starter** — carry the same icon files, rendered from
  `carbon-favicon.svg`.

## Typecheck

The workers and `offline.html` are plain JS: no oxlint, no typecheck, no
bundling. Check a worker with `node --check apps/erp/public/service-worker.js`.

## Design records

- Web push: `.ai/specs/2026-10-08-web-push-notifications.md`
- Notification jobs: `packages/jobs/AGENTS.md`
