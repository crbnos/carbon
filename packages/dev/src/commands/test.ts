// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// `crbn test`: the unit, integration and e2e tests, each suite on the run's
// own test stack (`services/test-stack.ts`). Nothing of a dev stack or of the
// checkout's env files reaches a suite.

import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { intro, log as clackLog, outro } from "@clack/prompts";
import { allSettled } from "better-all";
import { execa } from "execa";
import { join } from "pathe";
import pc from "picocolors";
import { getWorktreeRoot } from "../git.js";
import { ensureDockerRunning } from "../services/compose.js";
import { takeMachineLock } from "../services/machine-lock.js";
import { withAdmin } from "../services/service-schemas.js";
import { prepareTestDatabase } from "../services/test-database.js";
import {
  appEnv,
  stackProject,
  startTestStack,
  suiteEnv,
  TEST_USER_EMAIL,
  type TestStack
} from "../services/test-stack.js";
import {
  e2eDetail,
  integrationDetail,
  renderSummary,
  type SuiteDetail,
  type SuiteResult
} from "./test-summary.js";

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
  /** E2E: each app's `build` folder is here already (CI restores it): start
   *  it as it is. */
  built?: boolean;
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

  const results: SuiteResult[] = [];
  const suite = async (name: string, run: () => Promise<Ended>) => {
    const start = performance.now();
    log(`${name}: starting`);
    let passed = false;
    let detail: SuiteDetail = { failures: [] };
    try {
      const ended = await run();
      passed = typeof ended === "boolean" ? ended : ended.passed;
      if (typeof ended !== "boolean") detail = ended;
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
    results.push({
      name,
      passed,
      ms: performance.now() - start,
      counts: detail.counts,
      failures: detail.failures
    });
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
  // The suites' own output is long: the run ends with every suite's result in
  // one place, and each failed test with the file to open.
  // Plain lines, not a box: a box wraps to the terminal's width, which a
  // terminal does not always give.
  clackLog.message(`${pc.bold("Summary")}\n${renderSummary(results)}`);
  const failed = results.filter((result) => !result.passed);
  if (failed.length) {
    outro(`failed: ${failed.map((result) => result.name).join(", ")}`);
    process.exitCode = 1;
  } else {
    outro("every suite passed");
  }
}

/** How a suite ended: whether it passed, and what the summary says of it. */
type Ended = boolean | (SuiteDetail & { passed: boolean });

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
): Promise<Ended> {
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

  // The run's results as files: the summary reads them, and CI makes its
  // report from them (`packages/testing/src/integration-results.ts`), in the
  // directory it names. Naming a reporter replaces Vitest's own, so those
  // are named again.
  const reportDir =
    process.env.CARBON_TEST_REPORT_DIR ??
    mkdtempSync(join(tmpdir(), "crbn-test-"));
  const vitestJson = join(reportDir, "vitest.json");
  const reporters = [
    "--reporter=default",
    ...(process.env.GITHUB_ACTIONS === "true"
      ? ["--reporter=github-actions"]
      : []),
    "--reporter=json",
    `--outputFile.json=${vitestJson}`
  ];
  passed =
    (await runInherit(
      "pnpm",
      ["exec", "vitest", "run", ...reporters, ...options.args],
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
  const sqlResults: {
    file: string;
    passed: boolean;
    ms: number;
    output: string;
  }[] = [];
  for (const file of files) {
    const start = performance.now();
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
    // setup.sql makes what the tests read: it is no test.
    if (file !== "setup.sql" || result.exitCode !== 0) {
      sqlResults.push({
        file,
        passed: result.exitCode === 0,
        ms: Math.round(performance.now() - start),
        output: result.exitCode === 0 ? "" : (result.all ?? "")
      });
    }
    if (result.exitCode === 0) {
      log(`sql ${file}: passed`);
    } else {
      passed = false;
      clackLog.error(`sql ${file}: ${result.all ?? ""}`);
    }
  }
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(join(reportDir, "sql.json"), JSON.stringify(sqlResults));
  return {
    passed,
    ...integrationDetail(
      existsSync(vitestJson)
        ? JSON.parse(readFileSync(vitestJson, "utf8"))
        : undefined,
      sqlResults,
      root
    )
  };
}

/** The Playwright image of the version the browser tests run on. */
async function runnerImage(root: string): Promise<string> {
  const fromE2e = createRequire(join(root, "tests/e2e/package.json"));
  const { version } = JSON.parse(
    await readFile(fromE2e.resolve("@playwright/test/package.json"), "utf8")
  ) as { version: string };
  return `mcr.microsoft.com/playwright:v${version}-noble`;
}

/** Playwright's arguments, with the two it does not know taken out:
 *  `--changed-since <ref>`, by which the config picks the tests a change
 *  reaches, and `--also <files>`, test files of tests/e2e run beside them
 *  (the ones that failed in the run before). */
export function runnerArgs(args: readonly string[]): {
  args: string[];
  changedSince?: string;
  also?: string[];
} {
  let rest = [...args];
  const take = (option: string, problem: string) => {
    const at = rest.indexOf(option);
    if (at < 0) return undefined;
    const value = rest[at + 1];
    if (!value || value.startsWith("-")) throw new Error(problem);
    rest = rest.toSpliced(at, 2);
    return value;
  };
  const changedSince = take(
    "--changed-since",
    "--changed-since takes a git ref"
  );
  const also = take(
    "--also",
    "--also takes test files of tests/e2e, comma-separated"
  );
  return {
    args: rest,
    ...(changedSince ? { changedSince } : {}),
    ...(also ? { also: also.split(",").filter(Boolean) } : {})
  };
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

/** Whether the e2e suite builds the apps first: not when it tests images, nor
 *  when it is told the build is here. */
export function buildsApps(
  options: Pick<TestOptions, "erpImage" | "built">
): boolean {
  return !options.erpImage && !options.built;
}

/**
 * The browser tests, one run at a time on this machine: two at once, in two
 * worktrees, would each size their workers to the machine as if alone and
 * share it, and time out together. A second run waits for the first.
 */
async function e2eSuite(
  root: string,
  options: TestOptions,
  running: Running
): Promise<Ended> {
  const lock = await takeMachineLock(
    "e2e",
    `the browser tests in ${root} (pid ${process.pid})`,
    log
  );
  try {
    return await runE2eSuite(root, options, running);
  } finally {
    lock.release();
  }
}

/**
 * Whether the browsers run on this machine instead of in Playwright's image:
 * on a Mac, whose Docker VM gives them no GPU (25 tests summed 381-396 s on
 * the Mac against 607-622 s in Docker), and when a person watches them.
 */
function browsersOnHost(options: Pick<TestOptions, "headed">): boolean {
  return Boolean(options.headed) || process.platform === "darwin";
}

async function runE2eSuite(
  root: string,
  options: TestOptions,
  running: Running
): Promise<Ended> {
  const e2eDir = join(root, "tests/e2e");
  const playwright = join(e2eDir, "node_modules/.bin/playwright");
  const onHost = browsersOnHost(options);
  // The runner image, the stack and the build need nothing of each other, so
  // they start together; the probe waits for the image, and the apps below for
  // the stack and the build. Every one ends before a failure is thrown: one
  // still starting would leave its stack up after the run stopped.
  const startup = await allSettled({
    async image() {
      const image = await runnerImage(root);
      // Pulled with no time limit: the probe runs the image and has one, and
      // a first pull can take longer than the probe may.
      if (onHost) return image;
      const inspected = await execa("docker", ["image", "inspect", image], {
        reject: false
      });
      if (inspected.exitCode !== 0) {
        const start = performance.now();
        await execa("docker", ["pull", "--quiet", image]);
        log(`pulled ${image} in ${seconds(start)}`);
      }
      return image;
    },
    async browser() {
      if (!onHost) return;
      // Playwright's browser of its version, on this machine: downloaded once
      // into Playwright's cache, then found there in 0.3 s.
      await execa(
        playwright,
        ["install", options.headed ? "chromium" : "chromium-headless-shell"],
        { cwd: e2eDir, stdout: "inherit", stderr: "inherit" }
      );
    },
    async networking() {
      if (onHost) return;
      if (!(await hostNetworking(await this.$.image))) {
        throw new Error(
          "Turn on host networking: Docker Desktop → Settings → Resources → Network → Enable host networking."
        );
      }
    },
    async stack() {
      const stack = await startTestStack({ root, services: "e2e", log });
      // Stopped with the run whatever else fails.
      running.stacks.push(stack);
      return stack;
    },
    async built() {
      if (!buildsApps(options)) return;
      const start = performance.now();
      // A test build: no brotli copies and no minifying (packages/dev/vite.js).
      const built = await runInherit(
        "env",
        [
          "CARBON_TEST_BUILD=1",
          "pnpm",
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
  });
  for (const task of Object.values(startup)) {
    if (task.status === "rejected") throw task.reason;
  }
  const image = startup.image.status === "fulfilled" ? startup.image.value : "";
  const stack =
    startup.stack.status === "fulfilled" ? startup.stack.value : undefined;
  if (!stack) throw new Error("the browser stack did not start");
  const ports = stack.appPorts;
  if (!ports) throw new Error("the browser stack has no app ports");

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

  const { args, changedSince, also } = runnerArgs(options.args);
  const runnerEnv = {
    CARBON_TEST_ERP_URL: env.ERP_URL ?? "",
    CARBON_TEST_MES_URL: env.MES_URL ?? "",
    CARBON_TEST_EMAIL: TEST_USER_EMAIL,
    ...(stack.addresses.mailPort
      ? { CARBON_TEST_MAIL_URL: `http://127.0.0.1:${stack.addresses.mailPort}` }
      : {}),
    ...(changedSince ? { CARBON_TEST_CHANGED_SINCE: changedSince } : {}),
    ...(also ? { CARBON_TEST_ALSO: also.join(",") } : {}),
    ...(process.env.CARBON_TEST_SOURCE_URL
      ? { CARBON_TEST_SOURCE_URL: process.env.CARBON_TEST_SOURCE_URL }
      : {}),
    ...(process.env.CI ? { CI: process.env.CI } : {})
  };
  const started = Date.now();
  // What the runner's report says of the run, when this run wrote it.
  const ended = (passed: boolean): Ended => {
    const report = join(e2eDir, ".e2e/report.json");
    if (!existsSync(report) || statSync(report).mtimeMs < started) {
      return passed;
    }
    return { passed, ...e2eDetail(JSON.parse(readFileSync(report, "utf8"))) };
  };
  if (onHost) {
    return ended(
      await runInherit(
        playwright,
        ["test", ...(options.headed ? ["--headed"] : []), ...args],
        e2eDir,
        runnerEnv
      )
    );
  }
  const { stdout: common } = await execa(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: root }
  );
  const project = stackProject("e2e");
  const name = `${project}-runner`;
  running.containers.push(name);
  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;
  const passed = await runInherit(
    "docker",
    [
      "run",
      "--rm",
      // With this terminal, when there is one: the runner then colours its
      // output and shows the tests as they run, as it does outside Docker.
      ...(process.stdout.isTTY ? ["-t"] : []),
      "--name",
      name,
      // Grouped with the stack it tests (`stackProject`).
      "--label",
      `com.docker.compose.project=${project}`,
      "--label",
      "com.docker.compose.service=runner",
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
      "node_modules/.bin/playwright",
      "test",
      ...args
    ],
    root,
    runnerEnv
  );
  return ended(passed);
}
