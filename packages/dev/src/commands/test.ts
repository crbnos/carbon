// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// `crbn test`: the unit, integration and e2e tests, each suite on the run's
// own test stack (`services/test-stack.ts`). Nothing of a dev stack or of the
// checkout's env files reaches a suite.

import {
  appendFileSync,
  createWriteStream,
  mkdirSync,
  readdirSync,
  readFileSync
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { intro, log as clackLog, outro } from "@clack/prompts";
import { execa } from "execa";
import { join } from "pathe";
import { getWorktreeRoot } from "../git.js";
import { ensureDockerRunning } from "../services/compose.js";
import { withAdmin } from "../services/service-schemas.js";
import { prepareTestDatabase } from "../services/test-database.js";
import {
  appEnv,
  startTestStack,
  suiteEnv,
  TEST_USER_EMAIL,
  type TestStack
} from "../services/test-stack.js";

export type TestOptions = {
  unit: boolean;
  integration: boolean;
  e2e: boolean;
  /** Run no suite: build the snapshot image if it is missing, and start a
   *  stack from it. CI saves the image for the runs after it. */
  snapshot?: boolean;
  /** Keep the broadcast and search-index triggers on (the nightly run). */
  allTriggers: boolean;
  /** Write the database types and swagger from the test stack first. */
  generate: boolean;
  /** Run the browser on this machine, to watch it. */
  headed: boolean;
  erpImage?: string;
  mesImage?: string;
  /** What follows `--`: the runner's own arguments. */
  args: string[];
};

const log = (message: string) => clackLog.step(message);

const seconds = (start: number) =>
  `${((performance.now() - start) / 1000).toFixed(1)} s`;

/** What a run must stop when it ends or is interrupted. */
type Running = {
  stacks: TestStack[];
  processes: { kill(signal?: NodeJS.Signals): boolean }[];
  containers: string[];
};

async function stopAll(running: Running) {
  for (const child of running.processes) child.kill("SIGTERM");
  await Promise.allSettled(
    running.containers.map((name) =>
      execa("docker", ["rm", "-f", name], { reject: false })
    )
  );
  await Promise.allSettled(running.stacks.map((stack) => stack.stop()));
  running.stacks.length = 0;
  running.processes.length = 0;
  running.containers.length = 0;
}

export async function test(options: TestOptions): Promise<void> {
  const chosen = [options.unit, options.integration, options.e2e].filter(
    Boolean
  ).length;
  const all = chosen === 0 && !options.snapshot;
  const suites = {
    unit: all || options.unit,
    integration: all || options.integration,
    e2e: all || options.e2e
  };
  if (Object.values(suites).filter(Boolean).length > 1 && options.args.length) {
    throw new Error("Arguments after -- need one suite.");
  }
  const root = await getWorktreeRoot();
  intro("Carbon · test");
  const running: Running = { stacks: [], processes: [], containers: [] };
  const interrupted = async () => {
    log("stopping");
    await stopAll(running);
    process.exit(130);
  };
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);

  const failed: string[] = [];
  const suite = async (name: string, run: () => Promise<boolean>) => {
    const start = performance.now();
    log(`${name}: starting`);
    let passed = false;
    try {
      passed = await run();
    } catch (error) {
      clackLog.error(
        error instanceof Error ? (error.stack ?? error.message) : String(error)
      );
    } finally {
      await stopAll(running);
    }
    const ended = `${name}: ${passed ? "passed" : "failed"} in ${seconds(start)}`;
    if (passed) clackLog.success(ended);
    else clackLog.error(ended);
    if (!passed) failed.push(name);
  };

  try {
    if (suites.unit) {
      await suite("unit", () => runInherit("pnpm", ["run", "test"], root));
    }
    if (suites.integration || suites.e2e || options.snapshot) {
      await ensureDockerRunning();
    }
    if (options.snapshot) {
      await suite("snapshot", async () => {
        running.stacks.push(
          await startTestStack({ root, services: "integration", log })
        );
        return true;
      });
    }
    if (suites.integration) {
      await suite("integration", () =>
        integrationSuite(root, options, running)
      );
    }
    if (suites.e2e) {
      await suite("e2e", () => e2eSuite(root, options, running));
    }
  } finally {
    await stopAll(running);
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
  }
  if (failed.length) {
    outro(`failed: ${failed.join(", ")}`);
    process.exitCode = 1;
  } else {
    outro("every suite passed");
  }
}

/** The SQL tests' part of a run's summary page: the counts, and each file
 *  that failed with the end of what psql printed. */
export function sqlSummary(
  total: number,
  failed: readonly { file: string; output: string }[]
): string {
  const counts = [
    failed.length > 0 && `${failed.length} failed`,
    `${total - failed.length} passed`
  ].filter(Boolean);
  const lines = [
    "",
    `## SQL tests ${failed.length > 0 ? "🔴" : "🟢"}`,
    "",
    "```text",
    ` Test Files  ${counts.join(" | ")} (${total})`,
    "```"
  ];
  for (const { file, output } of failed) {
    const tail = output.trim().split("\n").slice(-15).join("\n");
    lines.push(
      "",
      `**× tests/integration/sql/${file}**`,
      "",
      "```text",
      tail.replaceAll("```", "'''"),
      "```"
    );
  }
  return `${lines.join("\n")}\n`;
}

/** What a suite's process takes of this one's environment: the shell's and
 *  Docker's, never a stack's. */
const PASSED_ON = [
  "PATH",
  "HOME",
  "TERM",
  "CI",
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  // What Vitest's own GitHub reporter reads: with them a run in Actions
  // marks each failure at its line and writes the run's summary page.
  "GITHUB_ACTIONS",
  "GITHUB_STEP_SUMMARY",
  "GITHUB_REPOSITORY",
  "GITHUB_SHA",
  "GITHUB_WORKSPACE"
];

/** Runs a command with this process's output; true if it exited 0. With
 *  `env`, the command gets that environment and `PASSED_ON` only. */
async function runInherit(
  command: string,
  args: string[],
  cwd: string,
  env?: Record<string, string>
): Promise<boolean> {
  const passed = Object.fromEntries(
    PASSED_ON.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    })
  );
  const result = await execa(command, args, {
    cwd,
    stdio: "inherit",
    reject: false,
    ...(env ? { env: { ...passed, ...env }, extendEnv: false } : {})
  });
  return result.exitCode === 0;
}

async function integrationSuite(
  root: string,
  options: TestOptions,
  running: Running
): Promise<boolean> {
  const stack = await startTestStack({ root, services: "integration", log });
  running.stacks.push(stack);
  const env = suiteEnv(stack.addresses, stack.jwt);
  const db = { port: stack.addresses.dbPort, database: "postgres" };
  let passed = true;

  if (options.generate) {
    for (const script of ["generate:types", "generate:swagger"]) {
      passed = (await runInherit("pnpm", ["run", script], root, env)) && passed;
    }
  }
  const prepared = await withAdmin(db, (c) =>
    prepareTestDatabase(c, { allTriggers: options.allTriggers })
  );
  log(prepared);

  passed =
    (await runInherit(
      "pnpm",
      ["exec", "vitest", "run", ...options.args],
      join(root, "tests"),
      env
    )) && passed;

  // What Postgres decides alone. Each file rolls its own transaction back;
  // they alter what the migrations made, so they run as its owner.
  const sql = join(root, "tests/integration/sql");
  const files = [
    "setup.sql",
    ...readdirSync(sql)
      .filter((file) => file.endsWith(".test.sql"))
      .toSorted()
  ];
  // They use psql's own commands, so psql runs them: the one in the
  // Postgres container, as the migrations' owner, from the checkout's root
  // (mounted at /repo), as some read repository files.
  const sqlFailed: { file: string; output: string }[] = [];
  for (const file of files) {
    const result = await execa(
      "docker",
      [
        "exec",
        "-w",
        "/repo",
        stack.postgresContainer,
        "psql",
        "-U",
        "supabase_admin",
        "-d",
        "postgres",
        "-X",
        "-q",
        "-v",
        "ON_ERROR_STOP=1",
        "-f",
        `tests/integration/sql/${file}`
      ],
      { reject: false, all: true }
    );
    if (result.exitCode === 0) {
      log(`sql ${file}: passed`);
    } else {
      passed = false;
      sqlFailed.push({ file, output: result.all ?? "" });
      clackLog.error(`sql ${file}: ${result.all ?? ""}`);
    }
  }
  // Vitest writes its own tests to the run's summary page in Actions; the
  // SQL tests are not Vitest's, so they are added under it.
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    appendFileSync(summary, sqlSummary(files.length, sqlFailed));
  }
  return passed;
}

/** The Playwright image of the version the e2e runner drives. */
function runnerImage(root: string): string {
  const fromE2e = createRequire(join(root, "tests/package.json"));
  const fromWeb = createRequire(fromE2e.resolve("@e2e-dev/web"));
  const { version } = JSON.parse(
    readFileSync(fromWeb.resolve("playwright-core/package.json"), "utf8")
  ) as { version: string };
  return `mcr.microsoft.com/playwright:v${version}-noble`;
}

/** Whether a container on the host network reaches this machine's ports:
 *  Linux always; Docker Desktop with host networking turned on. */
async function hostNetworking(image: string): Promise<boolean> {
  const server = createServer((_, res) => res.end("ok"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const { stdout } = await execa(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        "host",
        image,
        "curl",
        "-s",
        "-m",
        "5",
        `http://127.0.0.1:${port}/`
      ],
      { reject: false, timeout: 60_000 }
    );
    return stdout.trim() === "ok";
  } finally {
    server.close();
  }
}

async function waitForLogin(url: string, timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const ok = await fetch(`${url}/login`, {
      signal: AbortSignal.timeout(2000)
    })
      .then((r) => r.ok)
      .catch(() => false);
    if (ok) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`the ERP did not answer ${url}/login`);
}

async function e2eSuite(
  root: string,
  options: TestOptions,
  running: Running
): Promise<boolean> {
  const image = runnerImage(root);
  // Pulled first, with no time limit: the probe below runs the image and has
  // one, and a first pull can take longer than the probe may.
  if (!options.headed) {
    const inspected = await execa("docker", ["image", "inspect", image], {
      reject: false
    });
    if (inspected.exitCode !== 0) {
      const start = performance.now();
      await execa("docker", ["pull", "--quiet", image]);
      log(`pulled ${image} in ${seconds(start)}`);
    }
  }
  if (!options.headed && !(await hostNetworking(image))) {
    throw new Error(
      "Turn on host networking: Docker Desktop → Settings → Resources → Network → Enable host networking."
    );
  }
  const stack = await startTestStack({ root, services: "e2e", log });
  running.stacks.push(stack);
  const ports = stack.appPorts;
  if (!ports) throw new Error("the browser stack has no app ports");

  if (!options.erpImage) {
    const start = performance.now();
    const built = await runInherit(
      "pnpm",
      [
        "exec",
        "turbo",
        "run",
        "build",
        "--filter=erp",
        "--filter=mes",
        "--output-logs=errors-only"
      ],
      root
    );
    if (!built) throw new Error("the apps did not build");
    log(`built the apps in ${seconds(start)}`);
  }

  const env = appEnv(stack.addresses, stack.jwt, ports);
  // Through execa: its `cleanup` stops the apps if crbn itself dies.
  const apps = execa(process.execPath, [join(root, "tests/e2e/serve.ts")], {
    cwd: join(root, "tests/e2e"),
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      ...env,
      CARBON_TEST_STACK: "1",
      ...(options.erpImage ? { CARBON_TEST_ERP_IMAGE: options.erpImage } : {}),
      ...(options.mesImage ? { CARBON_TEST_MES_IMAGE: options.mesImage } : {})
    },
    extendEnv: false,
    stdin: "ignore",
    buffer: false,
    reject: false
  });
  running.processes.push(apps);
  const logFile = join(root, "tests/e2e/.e2e/app.log");
  mkdirSync(join(root, "tests/e2e/.e2e"), { recursive: true });
  const appLog = createWriteStream(logFile);
  apps.stdout?.pipe(appLog);
  apps.stderr?.pipe(appLog);
  const start = performance.now();
  await waitForLogin(env.ERP_URL ?? "");
  log(`the apps answer in ${seconds(start)} (log: tests/e2e/.e2e/app.log)`);

  const runnerEnv = {
    CARBON_TEST_ERP_URL: env.ERP_URL ?? "",
    CARBON_TEST_MES_URL: env.MES_URL ?? "",
    CARBON_TEST_EMAIL: TEST_USER_EMAIL,
    E2E_TELEMETRY_DISABLED: "1",
    ...(process.env.CARBON_TEST_SOURCE_URL
      ? { CARBON_TEST_SOURCE_URL: process.env.CARBON_TEST_SOURCE_URL }
      : {}),
    ...(process.env.CI ? { CI: process.env.CI } : {})
  };
  const e2eDir = join(root, "tests/e2e");
  if (options.headed) {
    return runInherit(
      join(root, "tests/node_modules/.bin/e2e"),
      ["run", "--headed", ...options.args],
      e2eDir,
      runnerEnv
    );
  }
  const { stdout: common } = await execa(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: root }
  );
  const name = `crbn-test-runner-${process.pid}`;
  running.containers.push(name);
  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;
  return runInherit(
    "docker",
    [
      "run",
      "--rm",
      "--name",
      name,
      // As Playwright's Docker guide says for Chromium: the host's shared
      // memory, since a container's 64 MB can crash it, and an init process
      // to reap the browser's children.
      "--ipc=host",
      "--init",
      "--network",
      "host",
      "--user",
      `${uid}:${gid}`,
      "-e",
      "HOME=/tmp",
      ...Object.keys(runnerEnv).flatMap((key) => ["-e", key]),
      "-v",
      `${root}:${root}`,
      ...(common.startsWith(root) ? [] : ["-v", `${common}:${common}`]),
      "-w",
      e2eDir,
      image,
      "../node_modules/.bin/e2e",
      "run",
      ...options.args
    ],
    root,
    runnerEnv
  );
}
