// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The engine's child process: one Vitest instance for one package, driven over
// IPC by `engine.ts`. It lives in its own process group, so the parent can kill
// it, and every test worker it started, when a mutant never finishes.
import type { Plugin } from "vite";
import { createVitest, type TestModule, type Vitest } from "vitest/node";
import type { HostReply, HostRequest } from "./engine";

const root = process.argv[2] as string;
let swap: { file: string; text: string } | null = null;

const plugin: Plugin = {
  name: "test-weight-swap",
  enforce: "pre",
  load(id) {
    return swap && id.split("?")[0] === swap.file ? swap.text : null;
  }
};

// The config the parent wrote (see `engine.ts`): the package's own, plus the
// plugin, read from this global.
const config = process.argv[3] as string;
(globalThis as { __testWeightSwap?: Plugin }).__testWeightSwap = plugin;

const vitest: Vitest = await createVitest({
  root,
  config,
  watch: false,
  reporters: [],
  // Each run evaluates the module afresh, so it sees the swap: the packages'
  // own config shares loaded modules between files.
  isolate: true,
  // The on-disk transform cache would serve the module without the plugin.
  fsModuleCache: false
});

/** Drops `file`'s cached transform from every project's Vite server. */
function forget(file: string) {
  for (const project of vitest.projects)
    for (const environment of Object.values(project.vite.environments))
      for (const module of environment.moduleGraph.getModulesByFile(file) ?? [])
        environment.moduleGraph.invalidateModule(module);
}

function outcome(modules: readonly TestModule[]): [string, boolean][] {
  const out: [string, boolean][] = [];
  for (const module of modules)
    for (const test of module.children.allTests()) {
      const { state } = test.result();
      if (state === "skipped" || state === "pending") continue;
      out.push([
        `${module.moduleId} :: ${test.fullName.replace(/ > /g, " ")}`,
        state === "passed"
      ]);
    }
  return out;
}

async function handle(request: HostRequest): Promise<HostReply> {
  if (request.kind === "related") {
    vitest.config.related = [request.file];
    try {
      const specs = await vitest.getRelevantTestSpecifications();
      return {
        kind: "files",
        files: [...new Set(specs.map((spec) => spec.moduleId))]
      };
    } finally {
      vitest.config.related = undefined;
    }
  }
  const previous = swap;
  swap = request.swap;
  for (const file of [previous?.file, swap?.file]) if (file) forget(file);
  const names = request.names ? new RegExp(request.names) : undefined;
  const specs = request.files.map((file) => {
    const project =
      vitest.projects.find((p) => p.matchesTestGlob(file)) ??
      vitest.getRootProject();
    return project.createSpecification(
      file,
      names ? { testNamePattern: names } : undefined
    );
  });
  const result = await vitest.runTestSpecifications(specs);
  return { kind: "outcome", tests: outcome(result.testModules) };
}

process.on("message", (message: { id: number; request: HostRequest }) => {
  handle(message.request).then(
    (reply) => process.send?.({ id: message.id, reply }),
    (error: unknown) =>
      process.send?.({
        id: message.id,
        reply: { kind: "error", message: String(error) }
      })
  );
});
// The parent is gone (killed, crashed): nothing will ask again.
process.on("disconnect", () => process.exit(0));
process.send?.({ id: 0, reply: { kind: "ready" } });
