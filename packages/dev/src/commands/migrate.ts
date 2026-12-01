// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { existsSync } from "node:fs";
import { intro, log, outro } from "@clack/prompts";
import { join } from "pathe";
import { loadEnvFiles, writeStackEnv } from "../env.js";
import { currentBranch } from "../git.js";
import { onShutdown, tryConnect } from "../helpers.js";
import {
  bootSharedServices,
  bootStack,
  ensureDockerRunning,
  ensureSharedNetwork,
  ensureSlugAvailable,
  stopStack,
  worktreeCpuLimits
} from "../services/compose.js";
import { wakeIfAsleep } from "../services/hibernate.js";
import {
  databaseTasks,
  serviceSchemasReady,
  waitForApi,
  waitForPostgres,
  waitForServiceSchemas
} from "../services/migrations.js";
import { branchToPrefix } from "../services/portless.js";
import { dumpServiceSchemas } from "../services/service-schemas.js";
import { provisionWorktreeData } from "../services/shared-db.js";
import { currentStack, type Stack } from "../stack.js";
import type { StackMode } from "../topology.js";
import { tasks } from "../ui.js";
import {
  persistSlug,
  readDevJwt,
  resolveSlot,
  stackDatabase,
  writeStackMode
} from "../worktree.js";

// Shared mode runs Postgres and Storage in crbn-shared, so only the 2 services
// that build their schemas in the worktree database boot here.
const MIGRATION_SERVICES: Record<StackMode, string[]> = {
  isolated: ["postgres", "gotrue", "storage", "realtime"],
  shared: ["gotrue", "realtime"]
};

// What swagger reads: PostgREST through the gateway.
const API_SERVICES = ["postgrest", "api-gw"];

// In CI, migrate needs only these of crbn-shared: Postgres, and Storage, which
// holds the worktree's tenant and builds the storage schema the migrations
// write into. The rest serve the apps.
const CI_SHARED_SERVICES = ["postgres", "storage"];

/** What a standalone migrate boots: crbn-shared's services in shared mode
 *  (empty: all of them), the worktree's before migrating, and the API's, for
 *  swagger, after. */
export function standaloneServices(mode: StackMode, ci: boolean) {
  return {
    shared: ci ? CI_SHARED_SERVICES : [],
    migration: MIGRATION_SERVICES[mode],
    api: API_SERVICES
  };
}

// Migrate the worktree's database. Against the running stack when its
// database answers; otherwise boot only the services whose schemas the
// migrations write into, migrate, and stop them again. `ci` boots fewer of
// them. `dumpSchemas` writes the file that stands in for them (`crbn e2e`).
export async function migrate(
  opts: { regen?: boolean; ci?: boolean; dumpSchemas?: boolean } = {}
) {
  const ci = opts.ci ?? false;
  const dumpSchemas = opts.dumpSchemas ?? false;
  const regen = opts.regen ?? true;
  intro("Carbon · dev migrate");
  if (dumpSchemas && !ci) {
    throw new Error(
      "--dump-service-schemas needs a fresh database and a throwaway stack: it runs only with CI set"
    );
  }

  let stack = await currentStack();
  loadEnvFiles(stack.root);
  if (await wakeIfAsleep(stack.slug)) log.info("woke the hibernated stack");

  const { db } = stack;
  if (db && (await tryConnect("127.0.0.1", db.port, 500))) {
    const apiUp =
      stack.ports !== null &&
      (await tryConnect("127.0.0.1", stack.ports.PORT_API, 500));
    // The shared Postgres is up for every worktree: this one's stack is up
    // when its gateway answers. Never boot or stop it then.
    if (apiUp || (stack.mode === "isolated" && !ci)) {
      if (apiUp) await waitForServiceSchemas(db);
      return migrateRunning(stack, regen, apiUp);
    }
    // Stack down, but GoTrue and Realtime built their schemas before.
    if (!ci && (await serviceSchemasReady(db).catch(() => false))) {
      return migrateRunning(stack, regen, false);
    }
  }

  // Compose reads .env.local: without one, no `crbn up` ran here yet.
  if (!existsSync(join(stack.root, ".env.local")))
    stack = await provision(stack);
  return migrateStandalone(stack, { regen, ci, dumpSchemas });
}

async function migrateRunning(stack: Stack, regen: boolean, swagger: boolean) {
  await tasks(
    databaseTasks(
      { ...stack, db: stack.db! },
      {
        migrate: true,
        regen,
        swagger
      }
    )
  );
  outro("done");
}

// Give the worktree a slot and an .env.local, in the mode `up` defaults to.
async function provision(stack: Stack): Promise<Stack> {
  log.info("provisioning worktree slot (first run)");
  await ensureDockerRunning();
  await ensureSlugAvailable(stack.slug, stack.root);
  persistSlug(stack.root, stack.slug);
  const slot = await resolveSlot(stack.slug, stack.root);
  writeStackMode(stack.slug, "shared");
  writeStackEnv(stack.root, {
    slug: stack.slug,
    ...slot,
    prefix: branchToPrefix(await currentBranch(stack.root), stack.slug),
    mode: "shared",
    database: stackDatabase(stack.slug, "shared"),
    cpuLimits: await worktreeCpuLimits(stack.root, "shared")
  });
  return currentStack();
}

async function migrateStandalone(
  stack: Stack,
  {
    regen,
    ci,
    dumpSchemas
  }: { regen: boolean; ci: boolean; dumpSchemas: boolean }
) {
  const db = stack.db!;
  // Null after `crbn down --purge`: it releases the slot and keeps .env.local.
  const { ports } = stack;
  if (dumpSchemas && stack.mode !== "shared") {
    throw new Error("--dump-service-schemas works on a shared-mode stack only");
  }
  const services = standaloneServices(stack.mode, ci);
  log.info(`booting migration services (${stack.project})`);
  await ensureDockerRunning();
  if (stack.mode === "shared") {
    const jwt = readDevJwt();
    const warning = await bootSharedServices(jwt, services.shared, { ci });
    if (warning) log.warn(warning);
    await provisionWorktreeData(db.database, jwt);
  } else {
    // The dev compose file joins carbon-shared in both modes.
    await ensureSharedNetwork();
  }

  let interrupted = false;
  const detach = onShutdown(() => {
    if (interrupted) return;
    interrupted = true;
    process.stderr.write("\ninterrupted — stopping services…\n");
    void stopStack(stack).finally(() => process.exit(130));
  });

  const startApi = ports
    ? async () => {
        await bootStack(stack, { services: services.api });
        await waitForApi(ports.PORT_API, readDevJwt().serviceKey);
      }
    : undefined;
  try {
    await bootStack(stack, { services: services.migration });
    await waitForPostgres(db);
    await waitForServiceSchemas(db);
    if (dumpSchemas) await dumpServiceSchemas(stack.root, db);
    await tasks(
      databaseTasks(
        { ...stack, db },
        {
          migrate: true,
          regen,
          swagger: ports !== null,
          startApi
        }
      )
    );
    if (regen && !ports) {
      log.warn("swagger skipped — this worktree has no slot (run `crbn up`)");
    }
  } finally {
    detach();
    log.info("stopping migration services");
    await stopStack(stack);
  }
  outro("done");
}
