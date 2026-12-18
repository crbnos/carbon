// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  configureSync,
  getConfig,
  getConsoleSink,
  getLogger as getLogTapeLogger,
  getTextFormatter,
  type LoggerConfig,
  type Logger as LogTapeLogger
} from "@logtape/logtape";
import { readEnv } from "./env";
import { resolveLevel } from "./levels";

/** Root category — every Carbon log sits under this prefix. */
export const CARBON_ROOT_CATEGORY = "carbon";

/** The access log's category, under the root. */
export const ACCESS_LOG_CATEGORY = "http";

/** LogTape's own warnings (a sink that threw, a bad configuration). */
export const META_LOGGER: LoggerConfig<"console", never> = {
  category: ["logtape", "meta"],
  lowestLevel: "warning",
  sinks: ["console"]
};

/** A LogTape logger with one name per level: `warning`, never the `warn` alias. */
export type Logger = Omit<LogTapeLogger, "warn">;

// A stack frame in a dependency or in Node itself.
const LIBRARY_FRAME = /^\s*at .*(?:[\\/]node_modules[\\/]|\(?node:)/;

// What a Postgres error or a DatabaseError says beyond its message.
const ERROR_FIELDS = ["detail", "hint", "constraint", "reason"] as const;

/**
 * An error and its causes, each as its message, the fields that explain it
 * and the app frames not already shown.
 */
function describeError(error: Error): string {
  const lines: string[] = [];
  const shown = new Set<string>();
  let current: unknown = error;
  for (let depth = 0; current instanceof Error && depth < 5; depth++) {
    const fields = new Map(Object.entries(current));
    const code = fields.get("code");
    const coded = typeof code === "string" ? ` [${code}]` : "";
    lines.push(
      `${depth ? "Caused by: " : ""}${current.name}: ${current.message}${coded}`
    );
    for (const field of ERROR_FIELDS) {
      const value = fields.get(field);
      if (value) lines.push(`    ${field}: ${String(value)}`);
    }
    for (const frame of current.stack?.split("\n") ?? []) {
      if (!frame.startsWith("    at ") || LIBRARY_FRAME.test(frame)) continue;
      if (shown.has(frame)) continue;
      shown.add(frame);
      lines.push(frame);
    }
    current = current.cause;
  }
  return lines.join("\n");
}

/**
 * A test's logs as text. LogTape's console default hands values to `console`
 * as `%o`, which in Node prints an error's stack, its hidden `[stack]` and
 * `[message]`, its cause twice and every empty field of a Postgres error; and
 * the frames of Kysely, pg and Node say nothing about the test. A test shows
 * its logs only when it fails (`silent: "passed-only"`).
 */
export const testFormatter = getTextFormatter({
  timestamp: "time",
  format: ({ timestamp, level, category, message }) =>
    `${timestamp} ${level} ${category} ${message}`,
  value: (value, inspect) =>
    value instanceof Error ? describeError(value) : inspect(value)
});

/**
 * Until an app configures logging, records go to a plain console sink instead
 * of being dropped. A script, a seed or a test then logs like the app does,
 * and a record written while a module loads is kept. The app's
 * `ensureLoggingConfigured` replaces this configuration.
 */
function configureFallback(): void {
  configureSync({
    sinks: {
      console: getConsoleSink(
        readEnv("VITEST") ? { formatter: testFormatter } : {}
      )
    },
    loggers: [
      {
        category: [CARBON_ROOT_CATEGORY],
        lowestLevel: resolveLevel(
          typeof document === "undefined" ? "server" : "browser"
        ),
        sinks: ["console"]
      },
      META_LOGGER
    ]
  });
}

/**
 * Get a logger scoped to a Carbon category.
 *
 * @example
 * getLogger("auth")          // ["carbon","auth"]
 * getLogger("erp", "sales")  // ["carbon","erp","sales"]
 * getLogger("jobs", fnName)  // ["carbon","jobs",fnName]
 */
export function getLogger(...category: string[]): Logger {
  if (getConfig() === null) configureFallback();
  return getLogTapeLogger([CARBON_ROOT_CATEGORY, ...category]);
}
