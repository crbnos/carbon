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
import {
  dumpServiceSchemas,
  loadServiceSchemas
} from "../services/service-schemas.js";
import { provisionWorktreeData } from "../services/shared-db.js";
import { testDatabase } from "../services/test-database.js";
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

// In CI, migrate needs only these of crbn-shared: Postgres, Storage, which
// holds the worktree's tenant and builds the storage schema the migrations
// write into, and Redis, which the database tests' permission-cache cases
// reach through the REDIS_URL in .env.local. The pooler, mail, imgproxy and
// the edge runtime serve the apps.
const CI_SHARED_SERVICES = ["postgres", "storage", "redis"];

/** What a standalone migrate boots: crbn-shared's services in shared mode
 *  (empty: all of them), the worktree's before migrating, and the API's after.
 *  With no services, Postgres and Redis, then the API: the schemas the rest
 *  build come from a file (`loadServiceSchemas`). */
export function standaloneServices(
  mode: StackMode,
  ci: boolean,
  noServices = false
) {
  if (noServices) {
    return { shared: ["postgres", "redis"], migration: [], api: API_SERVICES };
  }
  return {
    shared: ci ? CI_SHARED_SERVICES : [],
    migration: MIGRATION_SERVICES[mode],
    api: API_SERVICES
  };
}

// Migrate the worktree's database. Against the running stack when its
// database answers; otherwise boot only the services whose schemas the
// migrations write into, migrate, and stop them again. `ci` boots fewer of
// them and leaves them running with PostgREST and the gateway, once the API
// answers.
// `forTests` builds the database the ERP's database tests run on: no types, and
// boots neither GoTrue, Storage nor Realtime unless `allTriggers`. `dumpSchemas`
// writes the file that stands in for them.
export async function migrate(
  opts: {
    regen?: boolean;
    ci?: boolean;
    forTests?: boolean;
    allTriggers?: boolean;
    dumpSchemas?: boolean;
  } = {}
) {
  const ci = opts.ci ?? false;
  const forTests = opts.forTests ?? false;
  const allTriggers = opts.allTriggers ?? false;
  const dumpSchemas = opts.dumpSchemas ?? false;
  const regen = !forTests && (opts.regen ?? true);
  intro("Carbon · dev migrate");
  if ((forTests || dumpSchemas) && !ci) {
    throw new Error(
      "--for-tests and --dump-service-schemas need a fresh database and a throwaway stack: they run only with CI set"
    );
  }
  if (allTriggers && !forTests) {
    throw new Error("--all-triggers goes with --for-tests");
  }
  if (forTests && dumpSchemas) {
    throw new Error(
      "--dump-service-schemas reads the schemas the services build: run it without --for-tests"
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
    if (apiUp && forTests) {
      throw new Error(
        "--for-tests prepares a throwaway database, and this worktree's stack is up"
      );
    }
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
  return migrateStandalone(stack, {
    regen,
    ci,
    noServices: forTests && !allTriggers,
    dumpSchemas,
    tests: forTests ? { allTriggers } : null
  });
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
    noServices,
    dumpSchemas,
    tests
  }: {
    regen: boolean;
    ci: boolean;
    noServices: boolean;
    dumpSchemas: boolean;
    tests: { allTriggers: boolean } | null;
  }
) {
  const db = stack.db!;
  // Null after `crbn down --purge`: it releases the slot and keeps .env.local.
  const { ports } = stack;
  if (ci && !ports) {
    throw new Error(
      "in CI, migrate needs this worktree's slot, which `crbn down --purge` released: run `crbn up` first"
    );
  }
  if ((tests || dumpSchemas) && stack.mode !== "shared") {
    throw new Error(
      "--for-tests and --dump-service-schemas work on a shared-mode stack only"
    );
  }
  const services = standaloneServices(stack.mode, ci, noServices);
  log.info(`booting migration services (${stack.project})`);
  await ensureDockerRunning();
  if (stack.mode === "shared") {
    const jwt = readDevJwt();
    const warning = await bootSharedServices(jwt, services.shared, { ci });
    if (warning) log.warn(warning);
    await provisionWorktreeData(db.database, jwt, { storage: !noServices });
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

  // Swagger and CI both start the API, so the second call finds it up.
  let apiStarted = false;
  const startApi = ports
    ? async () => {
        if (apiStarted) return;
        await bootStack(stack, { services: services.api, noDeps: noServices });
        await waitForApi(ports.PORT_API, readDevJwt().serviceKey, {
          auth: !noServices
        });
        apiStarted = true;
      }
    : undefined;
  let serving = false;
  try {
    if (noServices) {
      await waitForPostgres(db);
      await loadServiceSchemas(stack.root, db);
    } else {
      await bootStack(stack, { services: services.migration });
      await waitForPostgres(db);
      await waitForServiceSchemas(db);
      if (dumpSchemas) await dumpServiceSchemas(stack.root, db);
    }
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
    if (ci && startApi) {
      await startApi();
      // After the API answers: PostgREST has read the schema, and reloads no more.
      if (tests) log.info(await testDatabase(db, tests));
      serving = true;
    }
  } finally {
    detach();
    if (!serving) {
      log.info("stopping migration services");
      await stopStack(stack);
    }
  }
  outro(
    serving && ports
      ? `the API answers on :${ports.PORT_API} (run \`crbn down\` to stop)`
      : "done"
  );
}
