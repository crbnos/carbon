// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { dirname, relative } from "node:path";
import type { Writable } from "node:stream";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult
} from "@playwright/test/reporter";
import type {
  RunnerTaskEventPack,
  RunnerTaskResultPack,
  RunnerTestCase,
  RunnerTestFile,
  RunnerTestSuite,
  SerializedError
} from "vitest";
import {
  createMethodsRPC,
  createVitest,
  DefaultReporter,
  generateFileHash,
  type TestSpecification,
  type Vitest
} from "vitest/node";

// The browser tests' run, printed by Vitest's own default reporter, as the
// integration run is: Playwright runs the tests, and each of its events goes
// to a Vitest that runs none, through the calls a Vitest worker makes
// (`createMethodsRPC`, as a custom pool does). Vitest then prints the files
// as they end, the window of running files in a terminal, the failures and
// the counts, all as it prints its own.

export interface VitestReporterOptions {
  /** A test or file that took longer is yellow and listed under its file. */
  slowTestThreshold?: number;
  /** Where Vitest prints: the process's own unless a test names them. */
  stdout?: Writable;
  stderr?: Writable;
}

type Task = RunnerTestFile | RunnerTestSuite | RunnerTestCase;
type Rpc = ReturnType<typeof createMethodsRPC>;
type Outcome = "pass" | "fail" | "skip";

/** The Vitest project the run prints under, its badge as `integration` is. */
const PROJECT = "e2e";

/** Playwright's error as Vitest prints one: its name, message and stack, and
 *  Playwright's frame of the line, which Vitest prints only for files its
 *  own server compiled. */
function serialize(error: TestError): SerializedError {
  const text = error.message ?? error.value ?? "";
  const named = text.match(/^(\w*Error): ([\s\S]*)$/);
  return {
    name: named?.[1] ?? "Error",
    message: named?.[2] ?? text,
    stack: error.stack ?? "",
    ...(error.snippet ? { codeFrame: error.snippet } : {})
  };
}

/** Vitest's reporter, with a test's and a file's time in seconds, as its
 *  summary prints the run's: a browser test takes seconds, not milliseconds. */
function inSeconds(reporter: DefaultReporter) {
  // Private in Vitest's types; it prints the time of both. Vitest still
  // colours it and decides what is slow: only `25199ms` becomes `25.20s`,
  // across the escape that dims the unit (`\W[2m`).
  const own = reporter as unknown as { getDurationPrefix(task: Task): string };
  const prefix = own.getDurationPrefix.bind(reporter);
  own.getDurationPrefix = (task) =>
    prefix(task).replace(
      /(\d+)(\W\[2m)?ms/,
      (_, ms: string, dim = "") => `${(Number(ms) / 1000).toFixed(2)}${dim}s`
    );
  return reporter;
}

export default class VitestReporter implements Reporter {
  // A plain field, not a parameter property: Node's type stripping refuses one.
  private readonly slow: number;
  private readonly streams: Pick<VitestReporterOptions, "stdout" | "stderr">;
  private readonly reporter = inSeconds(new DefaultReporter());
  private root = "";
  private files: RunnerTestFile[] = [];
  private tasks = new Map<Suite | TestCase, Task>();
  private suites = new Map<Task, Suite>();
  private prepared = new Set<Task>();
  private finished = new Set<TestCase>();
  private vitest: Vitest | undefined;
  private rpc: Rpc | undefined;
  private specifications: TestSpecification[] = [];
  /** Playwright's hooks do not wait: each call to Vitest waits its turn. */
  private queue: Promise<void> = Promise.resolve();

  constructor(options: VitestReporterOptions = {}) {
    this.slow = options.slowTestThreshold ?? 15_000;
    this.streams = { stdout: options.stdout, stderr: options.stderr };
  }

  printsToStdio() {
    return true;
  }

  onBegin(config: FullConfig, suite: Suite) {
    // Rooted at the tests folder, as the integration run is: a file reads
    // `e2e/sales/quote.e2e.ts` under the project's badge, as one of its reads
    // `integration/…`.
    this.root = dirname(config.rootDir);
    // ponytail: one Playwright project, as both e2e configs have; a second
    // would repeat each file under the same name.
    for (const project of suite.suites) {
      for (const file of project.suites) this.addFile(file);
    }
    this.then(async () => {
      this.vitest = await createVitest(
        {
          root: this.root,
          name: PROJECT,
          config: false,
          reporters: [this.reporter],
          slowTestThreshold: this.slow,
          watch: false,
          // A test's output shows only when it fails, as in the integration run.
          silent: "passed-only"
        },
        // Vite serves nothing here: no port, no socket.
        { server: { middlewareMode: true, ws: false } },
        this.streams
      );
      const project = this.vitest.getRootProject();
      this.rpc = createMethodsRPC(project, {});
      this.specifications = this.files.map((file) =>
        project.createSpecification(
          file.filepath,
          undefined,
          file.pool,
          file.id
        )
      );
      await this.reporter.onInit(this.vitest);
      this.vitest.state.collectPaths(
        this.specifications.map((specification) => specification.moduleId)
      );
      await this.reporter.onTestRunStart(this.specifications);
    });
  }

  onTestBegin(test: TestCase, result: TestResult) {
    // A retry is the same test running on: Vitest counts its tries.
    if (result.retry > 0) return;
    const task = this.taskOf(test);
    const at = result.startTime.getTime();
    this.then(async () => {
      const file = task.file;
      if (!this.prepared.has(file)) {
        await this.rpc?.onQueued(file);
        await this.rpc?.onCollected([file]);
        await this.prepare(file, at);
      }
      for (const suite of this.ancestors(task)) {
        if (!this.prepared.has(suite)) await this.prepare(suite, at);
      }
      await this.update(task, { state: "run", startTime: at }, "test-prepare");
    });
  }

  onStdOut(chunk: string | Buffer, test: void | TestCase) {
    this.log(chunk, test, "stdout");
  }

  onStdErr(chunk: string | Buffer, test: void | TestCase) {
    this.log(chunk, test, "stderr");
  }

  onTestEnd(test: TestCase, result: TestResult) {
    const outcome = test.outcome();
    // A failed try with a retry left is not the test's end.
    if (outcome === "unexpected" && result.retry < test.retries) return;
    const task = this.taskOf(test);
    const state: Outcome =
      outcome === "skipped"
        ? "skip"
        : outcome === "unexpected"
          ? "fail"
          : "pass";
    // Vitest counts a skipped test by its mode.
    if (state === "skip") task.mode = "skip";
    const first = test.results[0] ?? result;
    const duration = test.results.reduce((ms, each) => ms + each.duration, 0);
    this.then(async () => {
      await this.update(
        task,
        {
          state,
          startTime: first.startTime.getTime(),
          duration,
          retryCount: result.retry,
          ...(state === "fail" ? { errors: result.errors.map(serialize) } : {})
        },
        "test-finished"
      );
      // Counted here, in turn, not when Playwright says: the calls run behind
      // its events, and a file counted done before its last test's result
      // reached Vitest would end with that result missing.
      this.finished.add(test);
      // A describe, then its file, ends with its last test; the file's end
      // is what prints it.
      for (const suite of [...this.ancestors(task).reverse(), task.file]) {
        await this.finishIfDone(suite);
      }
    });
  }

  onError(error: TestError) {
    this.then(async () => {
      await this.rpc?.onUnhandledError(serialize(error), "Unhandled Error");
    });
  }

  async onEnd(result: FullResult) {
    await this.queue;
    const vitest = this.vitest;
    if (!vitest) return;
    // A run cut short ends the files it started with what they did.
    for (const file of this.files) {
      if (this.prepared.has(file) && file.result?.state === "run") {
        await this.update(file, this.outcomeOf(file), "suite-finished");
      }
    }
    const modules = this.specifications.flatMap((specification) =>
      specification.testModule ? [specification.testModule] : []
    );
    await this.reporter.onTestRunEnd(
      modules,
      vitest.state.getUnhandledErrors() as SerializedError[],
      result.status === "passed"
        ? "passed"
        : result.status === "failed"
          ? "failed"
          : "interrupted"
    );
    await vitest.close();
  }

  private then(step: () => Promise<void>) {
    this.queue = this.queue.then(step).catch((error: unknown) => {
      process.stderr.write(`vitest-reporter: ${String(error)}\n`);
    });
  }

  private log(
    chunk: string | Buffer,
    test: void | TestCase,
    type: "stdout" | "stderr"
  ) {
    // Output outside a test prints as it comes; Vitest's window keeps it above.
    if (!test) {
      process[type].write(chunk);
      return;
    }
    const taskId = this.taskOf(test).id;
    const content = chunk.toString();
    const time = Date.now();
    this.then(async () => {
      await this.rpc?.onUserConsoleLog({
        content,
        type,
        taskId,
        time,
        size: content.length
      });
    });
  }

  private taskOf(test: TestCase): RunnerTestCase {
    return this.tasks.get(test) as RunnerTestCase;
  }

  /** The describes around a task, the outermost first. */
  private ancestors(task: Task): RunnerTestSuite[] {
    const suites: RunnerTestSuite[] = [];
    for (let suite = task.suite; suite; suite = suite.suite)
      suites.unshift(suite);
    return suites;
  }

  private async prepare(task: RunnerTestFile | RunnerTestSuite, at: number) {
    this.prepared.add(task);
    await this.update(task, { state: "run", startTime: at }, "suite-prepare");
  }

  private async finishIfDone(task: RunnerTestFile | RunnerTestSuite) {
    const suite = this.suites.get(task);
    if (!suite || task.result?.state !== "run") return;
    if (!suite.allTests().every((test) => this.finished.has(test))) return;
    await this.update(task, this.outcomeOf(task), "suite-finished");
  }

  /** A file's or describe's result from its tests': failed if one failed,
   *  over the span from its first test's start to its last one's end. */
  private outcomeOf(task: RunnerTestFile | RunnerTestSuite) {
    const tests = (this.suites.get(task)?.allTests() ?? []).map((test) =>
      this.taskOf(test)
    );
    const results = tests.flatMap((test) => (test.result ? [test.result] : []));
    const start = Math.min(...results.map((r) => r.startTime ?? Infinity));
    const end = Math.max(
      ...results.map((r) => (r.startTime ?? 0) + (r.duration ?? 0))
    );
    const state: Outcome = results.some((r) => r.state === "fail")
      ? "fail"
      : results.every((r) => r.state === "skip")
        ? "skip"
        : "pass";
    return {
      state,
      startTime: Number.isFinite(start) ? start : undefined,
      duration: Number.isFinite(start) ? end - start : 0
    };
  }

  private async update(
    task: Task,
    result: RunnerTaskResultPack[1],
    event: RunnerTaskEventPack[1]
  ) {
    await this.rpc?.onTaskUpdate(
      [[task.id, result, task.meta]],
      [[task.id, event, undefined]]
    );
  }

  /** A Playwright file as the task Vitest's collector makes of a test file
   *  (`createFileTask`), with its describes and tests. */
  private addFile(suite: Suite) {
    const filepath = suite.location?.file ?? suite.title;
    const name = relative(this.root, filepath);
    const file = {
      id: generateFileHash(name, PROJECT),
      name,
      fullName: name,
      type: "suite",
      mode: "run",
      filepath,
      tasks: [],
      meta: Object.create(null),
      projectName: PROJECT,
      pool: "playwright",
      concurrencyId: 0,
      workerId: 0
    } as unknown as RunnerTestFile;
    file.file = file;
    this.files.push(file);
    this.tasks.set(suite, file);
    this.suites.set(file, suite);
    this.addChildren(suite, file, file, undefined);
  }

  /** As Vitest's collector: ids by position (`calculateSuiteHash`), a
   *  describe's parent suite unset at the top of the file, a test's suite its
   *  describe or the file. */
  private addChildren(
    suite: Suite,
    parent: RunnerTestFile | RunnerTestSuite,
    file: RunnerTestFile,
    describe: RunnerTestSuite | undefined
  ) {
    suite.entries().forEach((entry, index) => {
      const id = `${parent.id}_${index}`;
      const fullName = `${parent.fullName} > ${entry.title}`;
      const fullTestName = describe
        ? `${describe.fullTestName} > ${entry.title}`
        : entry.title;
      if (entry.type === "test") {
        const test = {
          id,
          name: entry.title,
          fullName,
          fullTestName,
          suite: describe ?? file,
          type: "test",
          file,
          timeout: entry.timeout,
          retry: entry.retries,
          repeats: 0,
          mode: "run",
          meta: Object.create(null),
          annotations: [],
          artifacts: [],
          benchmarks: [],
          tags: [],
          context: undefined,
          location: { line: entry.location.line, column: entry.location.column }
        } as unknown as RunnerTestCase;
        parent.tasks.push(test);
        this.tasks.set(entry, test);
        return;
      }
      const child = {
        id,
        type: "suite",
        name: entry.title,
        fullName,
        fullTestName,
        suite: describe,
        mode: "run",
        file,
        tasks: [],
        meta: Object.create(null),
        tags: []
      } as unknown as RunnerTestSuite;
      parent.tasks.push(child);
      this.tasks.set(entry, child);
      this.suites.set(child, entry);
      this.addChildren(entry, child, file, child);
    });
  }
}
